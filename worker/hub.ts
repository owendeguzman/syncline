import { DurableObject } from "cloudflare:workers";
import { nextState } from "./lib/delivery";
import { buildSearchUrl, fromSearchItem, WATCHED_REPOS } from "./lib/github";
import { percentile, perMinute, successRate } from "./lib/kpis";
import { mapEventToTask } from "./lib/mapping";
import { createTask, type TaskStore } from "./lib/mock-tasks-api";
import type { Attempt, EventRecord, EventStatus, Health, HubSnapshot, InboundEvent, TaskPayload } from "./lib/types";

const KEEP_EVENTS = 200;
const DEFAULT_FAILURE_RATE = 0.3;
const POLL_EVERY_MS = 60_000;
/** Only poll GitHub while someone has looked at the dashboard recently. No viewers, no API calls. */
const VIEWER_WINDOW_MS = 3 * 60_000;
/** Search results lag a little behind reality, so each poll looks back over this much of the previous window. */
const POLL_OVERLAP_MS = 2 * 60_000;
const FIRST_POLL_LOOKBACK_MS = 2 * 60 * 60_000;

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
    `);
  }

  // ---------- RPC methods called by the Worker ----------

  /** An event from a verified webhook. Duplicates are counted, because a resent webhook is worth showing. */
  async ingest(event: InboundEvent): Promise<{ result: IngestResult }> {
    const result = this.store(event, { countDuplicate: true });
    await this.scheduleAlarm();
    return { result };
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
    this.sql.exec("DELETE FROM events; DELETE FROM attempts; DELETE FROM tasks; DELETE FROM meta;");
    if (rate !== null) this.setMeta("failure_rate", rate);
    // Start over with a fresh look-back, straight away.
    this.setMeta("last_viewed_at", String(Date.now()));
    this.setMeta("next_poll_at", String(Date.now()));
    await this.scheduleAlarm();
  }

  async snapshot(): Promise<HubSnapshot> {
    const now = Date.now();
    await this.noteViewer(now);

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

    // Time to task for every event delivered in the last hour, and when each task was created.
    const deliveries = this.sql
      .exec(
        `SELECT a.at AS at, a.at + a.duration_ms - e.received_at AS ms FROM events e
         JOIN attempts a ON a.event_id = e.id AND a.ok = 1 WHERE a.at > ?`,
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

    const mapped = mapEventToTask(event);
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
    const response = createTask(this.taskStore(), task, id, this.failureRate(), now);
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
