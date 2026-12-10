import { describe, expect, it } from "vitest";
import type { InboundEvent } from "../lib/types";
import { fakeSql } from "../test/fake-sql";
import { EventStore, KEEP_ATTEMPTS } from "./event-store";
import { createSchema } from "./schema";

const event = (id: string): InboundEvent => ({
  id,
  type: "issue.opened",
  occurredAt: "2026-12-01T10:00:00Z",
  via: "poll",
  data: { repo: "vitejs/vite", number: 1, title: "t", author: "a", authorIsBot: false, url: "https://github.com/", labels: [], draft: false },
});
const task = { title: "t", description: "d", dueInDays: 1, priority: "normal" as const, link: "https://github.com/" };
const dead = { status: "dead" as const, attempts: 5, nextAttemptAt: null };

function setup() {
  const sql = fakeSql();
  createSchema(sql);
  return { sql, store: new EventStore(sql) };
}

const fail = (at: number) => ({ at, ok: false, statusCode: 500, error: "boom", durationMs: 100, taskId: null });

describe("EventStore attempt history", () => {
  it("keeps only the latest attempts when an event is retried again and again", () => {
    const { sql, store } = setup();
    const now = Date.now();
    store.insert(event("gh_1"), { task, skipReason: null }, now);
    for (let i = 0; i < 100; i++) {
      store.requeue("gh_1");
      store.recordAttempt("gh_1", fail(now + i), dead);
    }
    expect(Number(sql.exec("SELECT COUNT(*) AS c FROM attempts").one().c)).toBe(KEEP_ATTEMPTS);
    const [record] = store.latest(1);
    expect(record.history).toHaveLength(KEEP_ATTEMPTS);
    // Numbering keeps counting up and the newest attempt is last.
    expect(record.history.at(-1)?.n).toBe(100);
    expect(record.history[0].n).toBe(100 - KEEP_ATTEMPTS + 1);
  });

  it("drops attempts whose event is gone and attempts older than a week", () => {
    const { sql, store } = setup();
    const now = Date.now();
    store.insert(event("gh_1"), { task, skipReason: null }, now);
    store.recordAttempt("gh_1", fail(now - 8 * 24 * 60 * 60_000), dead);
    store.recordAttempt("gh_1", fail(now), dead);
    sql.exec("INSERT INTO attempts (event_id, n, at, ok, status_code, error, duration_ms) VALUES ('gh_gone', 1, ?, 0, 500, NULL, 1)", now);
    store.insert(event("gh_2"), { task, skipReason: null }, now); // pruning runs on insert
    const rows = sql.exec("SELECT event_id, n FROM attempts").toArray();
    expect(rows).toEqual([{ event_id: "gh_1", n: 2 }]);
  });
});

describe("EventStore skip reasons", () => {
  it("replaces a visitor's skip reason but keeps the allowed ones", () => {
    const { store } = setup();
    const now = Date.now();
    store.insert(event("gh_1"), { task: null, skipReason: "visitor text" }, now);
    store.insert(event("gh_2"), { task: null, skipReason: "Opened by a bot." }, now + 1);
    store.replaceSkipReasons(["Opened by a bot."], "Reset.");
    const byId = Object.fromEntries(store.latest(10).map((e) => [e.id, e.lastError]));
    expect(byId).toEqual({ gh_1: "Reset.", gh_2: "Opened by a bot." });
  });
});
