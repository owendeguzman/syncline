import { DurableObject } from "cloudflare:workers";
import { nextState } from "./lib/delivery";
import { mapEventToTask } from "./lib/mapping";
import { createTask, type TaskStore } from "./lib/mock-tasks-api";
import type { Attempt, CrmEvent, EventRecord, EventStatus, Health, HubSnapshot, TaskPayload } from "./lib/types";

const KEEP_EVENTS = 200;
const DEFAULT_FAILURE_RATE = 0.3;

type Row = Record<string, SqlStorageValue>;

/**
 * One Durable Object holds the whole sync pipeline: an inbox of events, their delivery attempts,
 * and a retry schedule driven by the Durable Object alarm. Requests to a single object run one at a time,
 * so there are no races between a webhook arriving and a retry firing.
 */
export class SyncHub extends DurableObject<Env> {
  private sql: SqlStorage;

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

  /** Store an incoming event and try to deliver it straight away. Duplicate event ids are ignored. */
  async ingest(event: CrmEvent): Promise<{ result: "accepted" | "duplicate" | "skipped" }> {
    const exists = this.sql.exec("SELECT 1 FROM events WHERE id = ?", event.id).toArray().length > 0;
    if (exists) {
      this.setMeta("duplicates_blocked", String(Number(this.getMeta("duplicates_blocked") ?? 0) + 1));
      return { result: "duplicate" };
    }

    const task = mapEventToTask(event);
    const status: EventStatus = task ? "pending" : "skipped";
    this.sql.exec(
      "INSERT INTO events (id, type, received_at, status, payload, task) VALUES (?, ?, ?, ?, ?, ?)",
      event.id, event.type, Date.now(), status, JSON.stringify(event), task ? JSON.stringify(task) : null,
    );
    this.prune();
    if (!task) return { result: "skipped" };

    this.deliver(event.id);
    await this.scheduleAlarm();
    return { result: "accepted" };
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
    this.sql.exec("DELETE FROM events; DELETE FROM attempts; DELETE FROM tasks; DELETE FROM meta;");
    await this.ctx.storage.deleteAlarm();
  }

  async snapshot(): Promise<HubSnapshot> {
    const now = Date.now();
    const events = this.sql
      .exec("SELECT * FROM events ORDER BY received_at DESC LIMIT 50")
      .toArray()
      .map((row) => this.toRecord(row));

    const count = (status: EventStatus) =>
      Number(this.sql.exec("SELECT COUNT(*) AS c FROM events WHERE status = ?", status).one().c);

    const recent = this.sql
      .exec("SELECT ok FROM attempts WHERE at > ?", now - 15 * 60_000)
      .toArray();
    const attemptSuccessRate = recent.length ? recent.filter((a) => a.ok === 1).length / recent.length : null;

    const latencies = this.sql
      .exec(
        `SELECT a.at + a.duration_ms - e.received_at AS ms FROM events e
         JOIN attempts a ON a.event_id = e.id AND a.ok = 1 ORDER BY ms`,
      )
      .toArray()
      .map((r) => Number(r.ms));
    const medianDeliveryMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;

    const stats = {
      received: Number(this.sql.exec("SELECT COUNT(*) AS c FROM events").one().c),
      delivered: count("delivered"),
      retrying: count("retrying") + count("pending"),
      dead: count("dead"),
      skipped: count("skipped"),
      duplicatesBlocked: Number(this.getMeta("duplicates_blocked") ?? 0),
      attemptSuccessRate,
      medianDeliveryMs,
    };

    let health: Health = "healthy";
    // "Failing" means a human has to act (something is dead-lettered). Retries alone are the system coping.
    if (stats.dead > 0) health = "failing";
    else if (stats.retrying > 0 || (attemptSuccessRate !== null && attemptSuccessRate < 0.9)) health = "degraded";

    return { health, stats, failureRate: this.failureRate(), events, serverTime: now };
  }

  // ---------- Retry scheduling ----------

  /** Fires when the earliest retry is due. Delivers everything that's due, then books the next alarm. */
  async alarm(): Promise<void> {
    const due = this.sql
      .exec("SELECT id FROM events WHERE status = 'retrying' AND next_attempt_at <= ?", Date.now())
      .toArray();
    for (const row of due) this.deliver(String(row.id));
    await this.scheduleAlarm();
  }

  private async scheduleAlarm(): Promise<void> {
    const next = this.sql
      .exec("SELECT MIN(next_attempt_at) AS t FROM events WHERE status = 'retrying'")
      .one().t;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Number(next));
  }

  // ---------- Delivery ----------

  private deliver(id: string): void {
    const row = this.sql.exec("SELECT attempts, task FROM events WHERE id = ?", id).toArray()[0];
    if (!row || row.task === null) return;
    const task = JSON.parse(String(row.task)) as TaskPayload;
    const now = Date.now();

    // The event id doubles as the idempotency key, so a retry can never create a second task.
    const response = createTask(this.taskStore(), task, id, this.failureRate(), now);
    const ok = response.statusCode >= 200 && response.statusCode < 300;
    const state = nextState(Number(row.attempts), { ok, statusCode: response.statusCode }, now);
    // The mock runs in-process, so latency is simulated rather than measured.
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
