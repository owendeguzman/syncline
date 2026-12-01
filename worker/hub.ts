import { DurableObject } from "cloudflare:workers";
import { nextState } from "./lib/delivery";
import { buildSearchUrl, fromSearchItem, WATCHED_REPOS } from "./lib/github";
import { percentile, perMinute, successRate } from "./lib/kpis";
import { createTask, type Fault, type TaskStore } from "./lib/mock-tasks-api";
import { DEFAULT_RULES, route, type Rule } from "./lib/rules";
import type { Attempt, EventRecord, EventStatus, Health, HubSnapshot, InboundEvent, Incident, IncidentReport, TaskPayload } from "./lib/types";

const KEEP_EVENTS = 200;
const DEFAULT_FAILURE_RATE = 0.3;
const POLL_EVERY_MS = 60_000;
/** Only poll GitHub while someone has looked at the dashboard recently. No viewers, no API calls. */
const VIEWER_WINDOW_MS = 3 * 60_000;
/** Search results lag a little behind reality, so each poll looks back over this much of the previous window. */
const POLL_OVERLAP_MS = 2 * 60_000;
const FIRST_POLL_LOOKBACK_MS = 2 * 60 * 60_000;
/** Chaos scenarios: how long the fault lasts, and how many recent events are re-synced through it. */
const FAULT_MS = 20_000;
const REPLAY_EVENTS = 12;

const SCENARIO_TITLE = {
  outage: "Task tool outage",
  ratelimit: "Rate-limit storm",
  attack: "Webhook attack",
} as const;

type Row = Record<string, SqlStorageValue>;
export type IngestResult = "accepted" | "duplicate" | "skipped";

/**
 * One Durable Object holds the whole pipeline: an inbox of events, their delivery attempts, the GitHub poller,
 * and a single alarm that wakes it for whichever comes first, the next retry or the next poll.
 * Storage calls in one object run one at a time, so a webhook and a retry can't race on the same event.
 */
export class SyncHub extends DurableObject<Env> {
  private sql: SqlStorage;
  private polling = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, type TEXT NOT NULL, received_at INTEGER NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER, task_id TEXT, last_error TEXT,
        payload TEXT NOT NULL, task TEXT
      );
      CREATE INDEX IF NOT EXISTS events_due ON events (status, next_attempt_at);
      CREATE TABLE IF NOT EXISTS attempts (
        event_id TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL,
        status_code INTEGER NOT NULL, error TEXT, duration_ms INTEGER NOT NULL, PRIMARY KEY (event_id, n)
      );
      CREATE TABLE IF NOT EXISTS tasks (
        idem_key TEXT PRIMARY KEY, id TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS incidents (
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, started_at INTEGER NOT NULL,
        fault_until INTEGER, fault_ended INTEGER NOT NULL DEFAULT 0, resolved_at INTEGER,
        affected TEXT NOT NULL, original_tasks TEXT NOT NULL, report TEXT
      );
    `);
  }

  // ---------- RPC methods called by the Worker ----------

  /** An event from a verified webhook. Duplicates are counted, because a resent webhook is worth showing. */
  async ingest(event: InboundEvent): Promise<{ result: IngestResult }> {
    const result = this.store(event, { countDuplicate: true });
    await this.scheduleAlarm();
    return { result };
  }

  // ---------- Routing rules ----------

  async setRules(rules: Rule[]): Promise<void> {
    this.setMeta("rules", JSON.stringify(rules));
  }

  async resetRules(): Promise<void> {
    this.sql.exec("DELETE FROM meta WHERE key = 'rules'");
  }

  private rules(): Rule[] {
    const stored = this.getMeta("rules");
    return stored ? (JSON.parse(stored) as Rule[]) : DEFAULT_RULES;
  }

  // ---------- Chaos scenarios ----------

  /**
   * Break the task tool for 20 seconds and re-sync the most recent delivered events through it.
   * Re-syncing is a real operation (after an outage you replay to be sure nothing was missed), and because
   * every delivery carries its idempotency key, a correct pipeline ends with the same task ids it started with.
   */
  async startScenario(kind: "outage" | "ratelimit"): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.openIncident()) return { ok: false, error: "A scenario is already running." };
    const picked = this.sql
      .exec("SELECT id, task_id FROM events WHERE status = 'delivered' ORDER BY received_at DESC, rowid DESC LIMIT ?", REPLAY_EVENTS)
      .toArray();
    if (picked.length < 3) return { ok: false, error: "Wait until a few tasks have been delivered, then try again." };

    const now = Date.now();
    const original = Object.fromEntries(picked.map((r) => [String(r.id), String(r.task_id)]));
    this.sql.exec(
      "INSERT INTO incidents (kind, started_at, fault_until, affected, original_tasks) VALUES (?, ?, ?, ?, ?)",
      kind, now, now + FAULT_MS, JSON.stringify(Object.keys(original)), JSON.stringify(original),
    );
    for (const id of Object.keys(original)) {
      this.sql.exec("UPDATE events SET status = 'pending', attempts = 0, next_attempt_at = NULL WHERE id = ?", id);
      this.deliver(id);
    }
    await this.scheduleAlarm();
    return { ok: true };
  }

  /** The webhook attack runs in the Worker (it needs the secret). This files its report. */
  async recordAttack(result: { startedAt: number; rejected: number; duplicates: number; stored: number }): Promise<void> {
    const now = Date.now();
    const report: IncidentReport = {
      affected: result.rejected + result.duplicates,
      failedAttempts: 0, maxAttempts: 0, delivered: 0, deadLettered: 0, lost: 0, sameTaskId: 0,
      duplicateTasks: 0, recoverMs: 0, durationMs: now - result.startedAt,
      rejected: result.rejected, duplicatesAbsorbed: result.duplicates, storedFromAttack: result.stored,
      timeline: [
        { at: result.startedAt, text: `Attack began: ${result.rejected} forged and ${result.duplicates} replayed webhooks`, tone: "bad" },
        { at: result.startedAt, text: `${result.rejected} forged webhooks rejected with 401 before touching storage`, tone: "ok" },
        { at: now, text: `${result.duplicates} replays acknowledged with 200 and ignored. No second tasks`, tone: "ok" },
        { at: now, text: `Resolved. ${result.stored} attack requests stored`, tone: result.stored ? "bad" : "ok" },
      ],
    };
    this.sql.exec(
      "INSERT INTO incidents (kind, started_at, fault_until, fault_ended, resolved_at, affected, original_tasks, report) VALUES ('attack', ?, NULL, 1, ?, '[]', '{}', ?)",
      result.startedAt, now, JSON.stringify(report),
    );
    this.pruneIncidents();
  }

  private openIncident(): Row | undefined {
    return this.sql.exec("SELECT * FROM incidents WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 1").toArray()[0];
  }

  /** The fault a running scenario is injecting right now, if any. */
  private activeFault(now: number): Fault {
    const open = this.openIncident();
    if (!open || Number(open.fault_ended) === 1 || open.fault_until === null || now >= Number(open.fault_until)) return null;
    return open.kind as Fault;
  }

  /** Move a running scenario along: end the fault when its time is up, and write the report once everything recovered. */
  private checkIncidents(now: number): void {
    const open = this.openIncident();
    if (!open) return;
    if (Number(open.fault_ended) === 0 && open.fault_until !== null && now >= Number(open.fault_until)) {
      this.sql.exec("UPDATE incidents SET fault_ended = 1 WHERE id = ?", open.id);
      open.fault_ended = 1;
    }
    if (Number(open.fault_ended) !== 1) return;

    const ids = JSON.parse(String(open.affected)) as string[];
    const marks = ids.map(() => "?").join(",");
    const unfinished = Number(
      this.sql.exec(`SELECT COUNT(*) AS c FROM events WHERE id IN (${marks}) AND status IN ('pending', 'retrying')`, ...ids).one().c,
    );
    if (unfinished > 0) return;

    const report = this.buildReport(open, now);
    this.sql.exec("UPDATE incidents SET resolved_at = ?, report = ? WHERE id = ?", now, JSON.stringify(report), open.id);
    this.pruneIncidents();
  }

  private buildReport(incident: Row, now: number): IncidentReport {
    const ids = JSON.parse(String(incident.affected)) as string[];
    const original = JSON.parse(String(incident.original_tasks)) as Record<string, string>;
    const started = Number(incident.started_at);
    const faultUntil = Number(incident.fault_until);
    const marks = ids.map(() => "?").join(",");

    const events = this.sql.exec(`SELECT id, status, task_id FROM events WHERE id IN (${marks})`, ...ids).toArray();
    const attempts = this.sql
      .exec(`SELECT event_id, at, ok FROM attempts WHERE event_id IN (${marks}) AND at >= ? ORDER BY at`, ...ids, started)
      .toArray()
      .map((a) => ({ id: String(a.event_id), at: Number(a.at), ok: a.ok === 1 }));

    const delivered = events.filter((e) => e.status === "delivered");
    const sameTaskId = delivered.filter((e) => original[String(e.id)] === String(e.task_id)).length;
    const dead = events.filter((e) => e.status === "dead").length;
    const perEvent = new Map<string, number>();
    for (const a of attempts) perEvent.set(a.id, (perEvent.get(a.id) ?? 0) + 1);
    const firstFail = attempts.find((a) => !a.ok);
    const firstOkAfter = attempts.find((a) => a.ok && a.at >= faultUntil);
    const lastOk = [...attempts].reverse().find((a) => a.ok);
    const label = SCENARIO_TITLE[incident.kind as "outage" | "ratelimit"];

    const timeline: IncidentReport["timeline"] = [
      { at: started, text: `${label} began. Re-syncing the ${ids.length} most recent tasks through it`, tone: "bad" },
    ];
    if (firstFail) timeline.push({ at: firstFail.at, text: `Deliveries failing (${incident.kind === "outage" ? "503" : "429"}). Retries scheduled with backoff`, tone: "warn" });
    timeline.push({ at: faultUntil, text: "Task tool healthy again", tone: "ok" });
    if (firstOkAfter) timeline.push({ at: firstOkAfter.at, text: "First retry succeeded", tone: "ok" });
    if (lastOk && delivered.length) timeline.push({ at: lastOk.at, text: `All ${delivered.length} delivered events have their original task`, tone: "ok" });
    if (dead) timeline.push({ at: now, text: `${dead} ran out of retries and were dead-lettered. They need a person`, tone: "bad" });
    timeline.push({ at: now, text: "Resolved", tone: dead ? "warn" : "ok" });

    return {
      affected: ids.length,
      failedAttempts: attempts.filter((a) => !a.ok).length,
      maxAttempts: Math.max(0, ...perEvent.values()),
      delivered: delivered.length,
      deadLettered: dead,
      lost: ids.length - delivered.length - dead,
      sameTaskId,
      duplicateTasks: delivered.length - sameTaskId,
      recoverMs: lastOk ? Math.max(0, lastOk.at - faultUntil) : null,
      durationMs: now - started,
      timeline,
    };
  }

  private pruneIncidents(): void {
    this.sql.exec("DELETE FROM incidents WHERE id NOT IN (SELECT id FROM incidents ORDER BY id DESC LIMIT 10)");
  }

  private incidentsForSnapshot(): Incident[] {
    return this.sql
      .exec("SELECT * FROM incidents ORDER BY id DESC LIMIT 10")
      .toArray()
      .map((row) => {
        const ids = JSON.parse(String(row.affected)) as string[];
        const progress = { delivered: 0, retrying: 0, dead: 0 };
        if (ids.length) {
          const marks = ids.map(() => "?").join(",");
          for (const e of this.sql.exec(`SELECT status FROM events WHERE id IN (${marks})`, ...ids).toArray()) {
            if (e.status === "delivered") progress.delivered++;
            else if (e.status === "dead") progress.dead++;
            else progress.retrying++;
          }
        }
        const resolved = row.resolved_at !== null;
        return {
          id: Number(row.id),
          kind: row.kind as Incident["kind"],
          title: SCENARIO_TITLE[row.kind as Incident["kind"]],
          startedAt: Number(row.started_at),
          faultUntil: row.fault_until === null ? null : Number(row.fault_until),
          resolvedAt: resolved ? Number(row.resolved_at) : null,
          status: resolved ? "resolved" : Number(row.fault_ended) === 1 ? "recovering" : "fault",
          affected: ids.length || (row.report ? (JSON.parse(String(row.report)) as IncidentReport).affected : 0),
          progress,
          report: row.report === null ? null : (JSON.parse(String(row.report)) as IncidentReport),
        };
      });
  }

  /** Count a webhook that failed its signature check. It never reaches the inbox, only this counter. */
  async noteRejected(): Promise<void> {
    this.setMeta("rejected", String(Number(this.getMeta("rejected") ?? 0) + 1));
  }

  /** Check GitHub right now, unless it was checked in the last few seconds. */
  async pollNow(): Promise<{ result: string }> {
    const last = Number(this.getMeta("last_poll_at") ?? 0);
    if (Date.now() - last < 10_000) return { result: "Checked a moment ago" };
    await this.poll();
    await this.scheduleAlarm();
    return { result: this.getMeta("last_poll_result") ?? "Done" };
  }

  /** Manually retry a dead event. It gets a fresh set of attempts; its history is kept. */
  async retry(id: string): Promise<boolean> {
    const row = this.sql.exec("SELECT status FROM events WHERE id = ?", id).toArray()[0];
    if (!row || row.status !== "dead") return false;
    this.sql.exec("UPDATE events SET attempts = 0, status = 'pending', next_attempt_at = NULL WHERE id = ?", id);
    this.deliver(id);
    await this.scheduleAlarm();
    return true;
  }

  async setFailureRate(rate: number): Promise<void> {
    this.setMeta("failure_rate", String(Math.min(1, Math.max(0, rate))));
  }

  async reset(): Promise<void> {
    const rate = this.getMeta("failure_rate");
    const rules = this.getMeta("rules");
    this.sql.exec("DELETE FROM events; DELETE FROM attempts; DELETE FROM tasks; DELETE FROM meta; DELETE FROM incidents;");
    if (rate !== null) this.setMeta("failure_rate", rate);
    if (rules !== null) this.setMeta("rules", rules);
    // Start over with a fresh look-back, straight away.
    this.setMeta("last_viewed_at", String(Date.now()));
    this.setMeta("next_poll_at", String(Date.now()));
    await this.scheduleAlarm();
  }

  async snapshot(): Promise<HubSnapshot> {
    const now = Date.now();
    await this.noteViewer(now);
    this.checkIncidents(now);

    const events = this.sql
      .exec("SELECT * FROM events ORDER BY received_at DESC, rowid DESC LIMIT 50")
      .toArray()
      .map((row) => this.toRecord(row));

    const count = (status: EventStatus) =>
      Number(this.sql.exec("SELECT COUNT(*) AS c FROM events WHERE status = ?", status).one().c);

    const hourAgo = now - 60 * 60_000;
    const attempts = this.sql
      .exec("SELECT at, ok FROM attempts WHERE at > ?", now - 30 * 60_000)
      .toArray()
      .map((a) => ({ at: Number(a.at), ok: a.ok === 1 }));
    const recentRate = successRate(attempts, now - 15 * 60_000, now + 1);
    const previousRate = successRate(attempts, now - 30 * 60_000, now - 15 * 60_000);

    // Time to task for every task created in the last hour. Only the first success counts:
    // a re-sync that finds the existing task didn't create one.
    const deliveries = this.sql
      .exec(
        `SELECT a.at AS at, a.at + a.duration_ms - e.received_at AS ms FROM events e
         JOIN attempts a ON a.event_id = e.id AND a.ok = 1
         WHERE a.at > ? AND a.n = (SELECT MIN(n) FROM attempts WHERE event_id = e.id AND ok = 1)`,
        hourAgo,
      )
      .toArray()
      .map((r) => ({ at: Number(r.at), ms: Number(r.ms) }));
    const latencies = deliveries.map((d) => d.ms).sort((x, y) => x - y);

    const stats = {
      received: Number(this.sql.exec("SELECT COUNT(*) AS c FROM events").one().c),
      delivered: count("delivered"),
      retrying: count("retrying") + count("pending"),
      dead: count("dead"),
      skipped: count("skipped"),
      duplicatesBlocked: Number(this.getMeta("duplicates_blocked") ?? 0),
      rejected: Number(this.getMeta("rejected") ?? 0),
      tasksPerMinute: perMinute(deliveries.map((d) => d.at), now),
      tasksLastHour: deliveries.length,
      successRate: recentRate,
      successRatePrevious: previousRate,
      p50DeliveryMs: percentile(latencies, 50),
      p95DeliveryMs: percentile(latencies, 95),
    };

    let health: Health = "healthy";
    // "Failing" means a person has to act (something is dead-lettered). Retries alone are the system coping.
    if (stats.dead > 0) health = "failing";
    else if (stats.retrying > 0 || (recentRate !== null && recentRate < 0.9)) health = "degraded";

    const num = (key: string) => {
      const v = this.getMeta(key);
      return v === null ? null : Number(v);
    };

    return {
      health,
      stats,
      failureRate: this.failureRate(),
      source: {
        repos: WATCHED_REPOS,
        lastPollAt: num("last_poll_at"),
        nextPollAt: num("next_poll_at"),
        lastResult: this.getMeta("last_poll_result"),
        ok: this.getMeta("poll_ok") !== "0",
        rateLimitRemaining: num("rate_remaining"),
      },
      rules: this.rules(),
      incidents: this.incidentsForSnapshot(),
      events,
      serverTime: now,
    };
  }

  // ---------- The alarm: retries and polling ----------

  async alarm(): Promise<void> {
    const now = Date.now();
    const due = this.sql
      .exec("SELECT id FROM events WHERE status = 'retrying' AND next_attempt_at <= ?", now)
      .toArray();
    for (const row of due) this.deliver(String(row.id));
    this.checkIncidents(now);

    const nextPoll = Number(this.getMeta("next_poll_at") ?? 0);
    if (this.hasViewer(now) && nextPoll <= now) await this.poll();

    await this.scheduleAlarm();
  }

  /** Book the alarm for the earliest thing that needs doing: a retry, or a poll if anyone is watching. */
  private async scheduleAlarm(): Promise<void> {
    const times: number[] = [];
    const retry = this.sql.exec("SELECT MIN(next_attempt_at) AS t FROM events WHERE status = 'retrying'").one().t;
    if (retry !== null) times.push(Number(retry));
    if (this.hasViewer(Date.now())) times.push(Number(this.getMeta("next_poll_at") ?? Date.now()));
    // Wake up when a scenario's fault is due to end.
    const open = this.openIncident();
    if (open && Number(open.fault_ended) === 0 && open.fault_until !== null) times.push(Number(open.fault_until));

    if (times.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...times));
  }

  /** Remember that someone is looking. If polling had gone quiet, wake it up now. */
  private async noteViewer(now: number): Promise<void> {
    const wasWatched = this.hasViewer(now);
    this.setMeta("last_viewed_at", String(now));
    if (!wasWatched) {
      const nextPoll = Number(this.getMeta("next_poll_at") ?? 0);
      if (nextPoll < now) this.setMeta("next_poll_at", String(now));
      await this.scheduleAlarm();
    }
  }

  private hasViewer(now: number): boolean {
    return now - Number(this.getMeta("last_viewed_at") ?? 0) < VIEWER_WINDOW_MS;
  }

  // ---------- GitHub polling ----------

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const now = Date.now();
    try {
      const cursor = this.getMeta("poll_cursor");
      const since = new Date(cursor ? Date.parse(cursor) - POLL_OVERLAP_MS : now - FIRST_POLL_LOOKBACK_MS);
      const headers: Record<string, string> = {
        accept: "application/vnd.github+json",
        "user-agent": "syncline-demo",
        "x-github-api-version": "2022-11-28",
      };
      if (this.env.GITHUB_TOKEN) headers.authorization = `Bearer ${this.env.GITHUB_TOKEN}`;

      const res = await fetch(buildSearchUrl(WATCHED_REPOS, since), { headers });
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining !== null) this.setMeta("rate_remaining", remaining);
      this.setMeta("last_poll_at", String(now));

      if (!res.ok) {
        // On a rate limit, wait until GitHub says the window resets instead of hammering it.
        const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
        const limited = res.status === 403 || res.status === 429;
        this.setMeta("poll_ok", "0");
        this.setMeta("last_poll_result", limited ? "GitHub rate limit reached, waiting for it to reset" : `GitHub answered ${res.status}`);
        this.setMeta("next_poll_at", String(limited && reset > now ? reset + 1_000 : now + POLL_EVERY_MS * 2));
        return;
      }

      const body = (await res.json()) as { items?: unknown[] };
      // Oldest first, so events land in the order they happened.
      const events = (body.items ?? []).map(fromSearchItem).filter((e): e is InboundEvent => e !== null).reverse();
      let fresh = 0;
      let seen = 0;
      for (const event of events) {
        // Overlapping poll windows see the same items again. That's expected, so it isn't counted as a duplicate.
        if (this.store(event, { countDuplicate: false }) === "duplicate") seen++;
        else fresh++;
      }
      const newest = events.at(-1)?.occurredAt;
      if (newest && (!cursor || newest > cursor)) this.setMeta("poll_cursor", newest);

      this.setMeta("poll_ok", "1");
      this.setMeta("last_poll_result", fresh === 0 ? "Nothing new" : `${fresh} new${seen ? `, ${seen} already seen` : ""}`);
      this.setMeta("next_poll_at", String(now + POLL_EVERY_MS));
    } catch (err) {
      this.setMeta("poll_ok", "0");
      this.setMeta("last_poll_result", `Couldn't reach GitHub: ${err instanceof Error ? err.message : "network error"}`);
      this.setMeta("next_poll_at", String(now + POLL_EVERY_MS * 2));
    } finally {
      this.polling = false;
    }
  }

  // ---------- Storing and delivering ----------

  private store(event: InboundEvent, opts: { countDuplicate: boolean }): IngestResult {
    const exists = this.sql.exec("SELECT 1 FROM events WHERE id = ?", event.id).toArray().length > 0;
    if (exists) {
      if (opts.countDuplicate) {
        this.setMeta("duplicates_blocked", String(Number(this.getMeta("duplicates_blocked") ?? 0) + 1));
      }
      return "duplicate";
    }

    const mapped = route(event, this.rules());
    const task = "task" in mapped ? mapped.task : null;
    this.sql.exec(
      "INSERT INTO events (id, type, received_at, status, payload, task, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)",
      event.id, event.type, Date.now(), task ? "pending" : "skipped", JSON.stringify(event),
      task ? JSON.stringify(task) : null, "skip" in mapped ? mapped.skip : null,
    );
    this.prune();
    if (!task) return "skipped";
    this.deliver(event.id);
    return "accepted";
  }

  private deliver(id: string): void {
    const row = this.sql.exec("SELECT attempts, task FROM events WHERE id = ?", id).toArray()[0];
    if (!row || row.task === null) return;
    const task = JSON.parse(String(row.task)) as TaskPayload;
    const now = Date.now();

    // The event id doubles as the idempotency key, so a retry can never create a second task.
    const response = createTask(this.taskStore(), task, id, this.failureRate(), now, Math.random, this.activeFault(now));
    const ok = response.statusCode >= 200 && response.statusCode < 300;
    const state = nextState(Number(row.attempts), { ok, statusCode: response.statusCode }, now);
    // The task tool runs in-process, so its latency is simulated rather than measured.
    const durationMs = response.statusCode === 0 ? 5_000 : 80 + Math.round(Math.random() * 320);

    const n = Number(this.sql.exec("SELECT COUNT(*) AS c FROM attempts WHERE event_id = ?", id).one().c) + 1;
    this.sql.exec(
      "INSERT INTO attempts (event_id, n, at, ok, status_code, error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, n, now, ok ? 1 : 0, response.statusCode, response.error, durationMs,
    );
    this.sql.exec(
      "UPDATE events SET status = ?, attempts = ?, next_attempt_at = ?, task_id = ?, last_error = ? WHERE id = ?",
      state.status, state.attempts, state.nextAttemptAt, response.taskId, response.error, id,
    );
  }

  private taskStore(): TaskStore {
    return {
      findByKey: (key) => {
        const row = this.sql.exec("SELECT id FROM tasks WHERE idem_key = ?", key).toArray()[0];
        return row ? String(row.id) : null;
      },
      insert: (key, id, task, now) => {
        this.sql.exec(
          "INSERT INTO tasks (idem_key, id, payload, created_at) VALUES (?, ?, ?, ?)",
          key, id, JSON.stringify(task), now,
        );
      },
    };
  }

  // ---------- Helpers ----------

  private failureRate(): number {
    const stored = this.getMeta("failure_rate");
    return stored === null ? DEFAULT_FAILURE_RATE : Number(stored);
  }

  private getMeta(key: string): string | null {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? String(row.value) : null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  /** The demo is public, so storage is capped: only the newest events are kept. */
  private prune(): void {
    const old = `SELECT id FROM events ORDER BY received_at DESC LIMIT -1 OFFSET ${KEEP_EVENTS}`;
    this.sql.exec(`DELETE FROM attempts WHERE event_id IN (${old})`);
    this.sql.exec(`DELETE FROM tasks WHERE idem_key IN (${old})`);
    this.sql.exec(`DELETE FROM events WHERE id IN (${old})`);
  }

  private toRecord(row: Row): EventRecord {
    const history: Attempt[] = this.sql
      .exec("SELECT * FROM attempts WHERE event_id = ? ORDER BY n", row.id)
      .toArray()
      .map((a) => ({
        n: Number(a.n),
        at: Number(a.at),
        ok: a.ok === 1,
        statusCode: Number(a.status_code),
        error: a.error === null ? null : String(a.error),
        durationMs: Number(a.duration_ms),
      }));
    return {
      id: String(row.id),
      type: row.type as EventRecord["type"],
      receivedAt: Number(row.received_at),
      status: row.status as EventStatus,
      attempts: Number(row.attempts),
      nextAttemptAt: row.next_attempt_at === null ? null : Number(row.next_attempt_at),
      taskId: row.task_id === null ? null : String(row.task_id),
      lastError: row.last_error === null ? null : String(row.last_error),
      payload: JSON.parse(String(row.payload)),
      task: row.task === null ? null : JSON.parse(String(row.task)),
      history,
    };
  }
}
