import type { DeliveryState } from "../lib/delivery";
import type { TaskStore } from "../lib/mock-tasks-api";
import type { Attempt, EventRecord, EventStatus, InboundEvent, TaskPayload } from "../lib/types";

/** The demo is public, so storage is capped at the newest events. */
const KEEP_EVENTS = 200;
/** Each event keeps only its latest attempts, so retrying one event again and again can't grow storage. */
export const KEEP_ATTEMPTS = 24;
/** Attempts older than this are dropped, whatever their event. */
const KEEP_ATTEMPTS_MS = 7 * 24 * 60 * 60_000;

type Row = Record<string, SqlStorageValue>;

/**
 * Every SQL query about events, delivery attempts and the simulated task tool's tasks.
 *
 * Why a separate store: SyncHub should read like a description of the pipeline ("store it, deliver it,
 * schedule a retry"), not like a wall of SQL. Keeping the queries here means each one has a name.
 */
export class EventStore {
  constructor(private sql: SqlStorage) {}

  exists(id: string): boolean {
    return this.sql.exec("SELECT 1 FROM events WHERE id = ?", id).toArray().length > 0;
  }

  insert(event: InboundEvent, routed: { task: TaskPayload | null; skipReason: string | null }, now: number): void {
    this.sql.exec(
      "INSERT INTO events (id, type, received_at, status, payload, task, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)",
      event.id, event.type, now, routed.task ? "pending" : "skipped",
      JSON.stringify(event), routed.task ? JSON.stringify(routed.task) : null, routed.skipReason,
    );
    this.prune();
  }

  /** What deliver() needs: the task to send and how many attempts this cycle has had. */
  deliveryInput(id: string): { task: TaskPayload; attempts: number } | null {
    const row = this.sql.exec("SELECT attempts, task FROM events WHERE id = ?", id).toArray()[0];
    if (!row || row.task === null) return null;
    return { task: JSON.parse(String(row.task)) as TaskPayload, attempts: Number(row.attempts) };
  }

  recordAttempt(
    id: string,
    attempt: { at: number; ok: boolean; statusCode: number; error: string | null; durationMs: number; taskId: string | null },
    state: DeliveryState,
  ): void {
    // MAX, not COUNT: old attempts get trimmed, and n must keep counting up across the event's life.
    const n = Number(this.sql.exec("SELECT COALESCE(MAX(n), 0) AS m FROM attempts WHERE event_id = ?", id).one().m) + 1;
    this.sql.exec(
      "INSERT INTO attempts (event_id, n, at, ok, status_code, error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, n, attempt.at, attempt.ok ? 1 : 0, attempt.statusCode, attempt.error, attempt.durationMs,
    );
    this.sql.exec(
      "UPDATE events SET status = ?, attempts = ?, next_attempt_at = ?, task_id = ?, last_error = ? WHERE id = ?",
      state.status, state.attempts, state.nextAttemptAt, attempt.taskId, attempt.error, id,
    );
    this.trimAttempts(id);
  }

  /** Put an event back in the queue with a fresh set of attempts. Its latest KEEP_ATTEMPTS attempts are kept. */
  requeue(id: string): void {
    this.sql.exec("UPDATE events SET status = 'pending', attempts = 0, next_attempt_at = NULL WHERE id = ?", id);
    this.trimAttempts(id);
  }

  /**
   * A skip reason is copied from the rule into the event, and rule text is written by visitors.
   * When the rules go back to the defaults, any reason that isn't one of `allowed` is replaced, so a
   * visitor's text doesn't outlive their rules.
   */
  replaceSkipReasons(allowed: string[], replacement: string): void {
    this.sql.exec(
      `UPDATE events SET last_error = ? WHERE status = 'skipped' AND last_error IS NOT NULL AND last_error NOT IN (${placeholders(allowed)})`,
      replacement, ...allowed,
    );
  }

  status(id: string): EventStatus | null {
    const row = this.sql.exec("SELECT status FROM events WHERE id = ?", id).toArray()[0];
    return row ? (row.status as EventStatus) : null;
  }

  dueForRetry(now: number): string[] {
    return this.sql
      .exec("SELECT id FROM events WHERE status = 'retrying' AND next_attempt_at <= ?", now)
      .toArray()
      .map((r) => String(r.id));
  }

  nextRetryAt(): number | null {
    const t = this.sql.exec("SELECT MIN(next_attempt_at) AS t FROM events WHERE status = 'retrying'").one().t;
    return t === null ? null : Number(t);
  }

  /** The most recently delivered events with their task ids. Used by the chaos scenarios. */
  recentlyDelivered(limit: number): Array<{ id: string; taskId: string }> {
    return this.sql
      .exec("SELECT id, task_id FROM events WHERE status = 'delivered' ORDER BY received_at DESC, rowid DESC LIMIT ?", limit)
      .toArray()
      .map((r) => ({ id: String(r.id), taskId: String(r.task_id) }));
  }

  /** Status and task id for a set of events. */
  outcomes(ids: string[]): Array<{ id: string; status: EventStatus; taskId: string | null }> {
    if (ids.length === 0) return [];
    return this.sql
      .exec(`SELECT id, status, task_id FROM events WHERE id IN (${placeholders(ids)})`, ...ids)
      .toArray()
      .map((r) => ({ id: String(r.id), status: r.status as EventStatus, taskId: r.task_id === null ? null : String(r.task_id) }));
  }

  attemptsSince(ids: string[], since: number): Array<{ eventId: string; at: number; ok: boolean }> {
    if (ids.length === 0) return [];
    return this.sql
      .exec(`SELECT event_id, at, ok FROM attempts WHERE event_id IN (${placeholders(ids)}) AND at >= ? ORDER BY at`, ...ids, since)
      .toArray()
      .map((a) => ({ eventId: String(a.event_id), at: Number(a.at), ok: a.ok === 1 }));
  }

  /** Newest first. Ties (events stored in the same poll) are broken by insert order. */
  latest(limit: number): EventRecord[] {
    return this.sql
      .exec("SELECT * FROM events ORDER BY received_at DESC, rowid DESC LIMIT ?", limit)
      .toArray()
      .map((row) => this.toRecord(row));
  }

  countAll(): number {
    return Number(this.sql.exec("SELECT COUNT(*) AS c FROM events").one().c);
  }

  countByStatus(status: EventStatus): number {
    return Number(this.sql.exec("SELECT COUNT(*) AS c FROM events WHERE status = ?", status).one().c);
  }

  /** The simulated task tool keeps its tasks in the same database, behind this small interface. */
  taskStore(): TaskStore {
    return {
      findByKey: (key) => {
        const row = this.sql.exec("SELECT id FROM tasks WHERE idem_key = ?", key).toArray()[0];
        return row ? String(row.id) : null;
      },
      insert: (key, id, task, now) => {
        this.sql.exec("INSERT INTO tasks (idem_key, id, payload, created_at) VALUES (?, ?, ?, ?)", key, id, JSON.stringify(task), now);
      },
    };
  }

  clear(): void {
    this.sql.exec("DELETE FROM events; DELETE FROM attempts; DELETE FROM tasks;");
  }

  private prune(): void {
    const old = `SELECT id FROM events ORDER BY received_at DESC LIMIT -1 OFFSET ${KEEP_EVENTS}`;
    this.sql.exec(`DELETE FROM attempts WHERE event_id IN (${old})`);
    this.sql.exec(`DELETE FROM tasks WHERE idem_key IN (${old})`);
    this.sql.exec(`DELETE FROM events WHERE id IN (${old})`);
    this.sql.exec("DELETE FROM attempts WHERE event_id NOT IN (SELECT id FROM events) OR at < ?", Date.now() - KEEP_ATTEMPTS_MS);
  }

  private trimAttempts(id: string): void {
    this.sql.exec(
      "DELETE FROM attempts WHERE event_id = ? AND n <= (SELECT MAX(n) FROM attempts WHERE event_id = ?) - ?",
      id, id, KEEP_ATTEMPTS,
    );
  }

  private toRecord(row: Row): EventRecord {
    const history: Attempt[] = this.sql
      .exec("SELECT * FROM attempts WHERE event_id = ? ORDER BY n DESC LIMIT ?", row.id, KEEP_ATTEMPTS)
      .toArray()
      .reverse()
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

/** "?, ?, ?" for an IN (...) clause. Values are always passed as bindings, never pasted into SQL. */
export function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(", ");
}
