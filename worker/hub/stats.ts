import { percentile, perMinute, successRate } from "../lib/kpis";
import type { Health, HubStats } from "../lib/types";
import type { EventStore } from "./event-store";
import type { Settings } from "./settings";

const MINUTE = 60_000;

/** The numbers on the dashboard, and the health they add up to. */
export function computeStats(sql: SqlStorage, events: EventStore, settings: Settings, now: number): { stats: HubStats; health: Health } {
  const attempts = sql
    .exec("SELECT at, ok FROM attempts WHERE at > ?", now - 30 * MINUTE)
    .toArray()
    .map((a) => ({ at: Number(a.at), ok: a.ok === 1 }));
  const recentRate = successRate(attempts, now - 15 * MINUTE, now + 1);
  const previousRate = successRate(attempts, now - 30 * MINUTE, now - 15 * MINUTE);

  // Tasks created in the last hour, and how long each took from "received" to "task exists".
  // Why only the first successful attempt per event: a re-sync that gets the existing task back
  // (chaos scenarios) didn't create a task, and counting it would inflate both numbers.
  const created = sql
    .exec(
      `SELECT a.at AS at, a.at + a.duration_ms - e.received_at AS ms
       FROM events e JOIN attempts a ON a.event_id = e.id AND a.ok = 1
       WHERE a.at > ? AND a.n = (SELECT MIN(n) FROM attempts WHERE event_id = e.id AND ok = 1)`,
      now - 60 * MINUTE,
    )
    .toArray()
    .map((r) => ({ at: Number(r.at), ms: Number(r.ms) }));
  const latencies = created.map((c) => c.ms).sort((x, y) => x - y);

  const stats: HubStats = {
    received: events.countAll(),
    delivered: events.countByStatus("delivered"),
    retrying: events.countByStatus("retrying") + events.countByStatus("pending"),
    dead: events.countByStatus("dead"),
    skipped: events.countByStatus("skipped"),
    duplicatesBlocked: settings.duplicatesBlocked,
    rejected: settings.rejected,
    tasksPerMinute: perMinute(created.map((c) => c.at), now),
    tasksLastHour: created.length,
    successRate: recentRate,
    successRatePrevious: previousRate,
    // Why p50 and p95 instead of an average: one 5-second timeout drags an average up and hides
    // that most tasks are fast. The median says "typical", the 95th percentile says "worst case, mostly".
    p50DeliveryMs: percentile(latencies, 50),
    p95DeliveryMs: percentile(latencies, 95),
  };

  // "Failing" means a person has to act (something is dead-lettered).
  // Retries on their own are the system coping, so they only make it "degraded".
  let health: Health = "healthy";
  if (stats.dead > 0) health = "failing";
  else if (stats.retrying > 0 || (recentRate !== null && recentRate < 0.9)) health = "degraded";

  return { stats, health };
}
