/**
 * The SQLite schema inside the Durable Object.
 *
 * Why SQLite in a Durable Object (and not D1 or KV): the pipeline needs transactions-per-request and a strict
 * order of operations on the same event (a webhook and a retry must never race). A single Durable Object gives
 * one-at-a-time execution for free, and its built-in SQLite means no separate database to provision.
 *
 * Why JSON in TEXT columns for payload/task: they're only ever read back whole, never queried by field,
 * so a column per field would add migrations without adding anything.
 */
export function createSchema(sql: SqlStorage): void {
  sql.exec(`
    -- One row per GitHub issue or PR we've seen. id is "gh_<GitHub id>", so the same item can't be stored twice.
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,                 -- issue.opened | pr.opened
      received_at INTEGER NOT NULL,       -- ms since epoch
      status TEXT NOT NULL,               -- pending | retrying | delivered | dead | skipped
      attempts INTEGER NOT NULL DEFAULT 0,-- attempts in the current delivery cycle (reset by a manual retry)
      next_attempt_at INTEGER,            -- when the next retry is due, while status = retrying
      task_id TEXT,                       -- the task the task tool returned
      last_error TEXT,                    -- last delivery error, or the routing rule's reason for skipping
      payload TEXT NOT NULL,              -- the InboundEvent as JSON
      task TEXT                           -- the TaskPayload we send, as JSON (NULL when skipped)
    );
    CREATE INDEX IF NOT EXISTS events_due ON events (status, next_attempt_at);

    -- Every delivery attempt, kept for the timeline in the UI and for the incident reports.
    CREATE TABLE IF NOT EXISTS attempts (
      event_id TEXT NOT NULL,
      n INTEGER NOT NULL,                 -- 1, 2, 3… across the event's whole life
      at INTEGER NOT NULL,
      ok INTEGER NOT NULL,                -- 0 | 1
      status_code INTEGER NOT NULL,       -- 0 means timeout
      error TEXT,
      duration_ms INTEGER NOT NULL,
      PRIMARY KEY (event_id, n)
    );

    -- The simulated task tool's own storage. idem_key is the idempotency key: one task per key, ever.
    CREATE TABLE IF NOT EXISTS tasks (
      idem_key TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    -- Small key/value settings and counters. Read through Settings, never directly.
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- Chaos scenarios. A row is "open" until resolved_at is set; the report is written once, at the end.
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,                 -- outage | ratelimit | attack
      started_at INTEGER NOT NULL,
      fault_until INTEGER,                -- when the injected fault stops
      fault_ended INTEGER NOT NULL DEFAULT 0,
      resolved_at INTEGER,
      affected TEXT NOT NULL,             -- JSON array of event ids re-synced through the fault
      original_tasks TEXT NOT NULL,       -- JSON {eventId: taskId} before the fault, to prove nothing was duplicated
      report TEXT                         -- JSON IncidentReport
    );
  `);
}
