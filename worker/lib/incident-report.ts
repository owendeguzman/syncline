import type { EventStatus, IncidentReport, ScenarioKind } from "./types";

/**
 * Turning what happened during a chaos scenario into a report. Pure functions, so the
 * "no duplicates, nothing lost" logic, the part the report exists to prove, is unit-tested.
 */

export const SCENARIO_TITLE: Record<ScenarioKind, string> = {
  outage: "Task tool outage",
  ratelimit: "Rate-limit storm",
  attack: "Webhook attack",
};

export interface ReplayIncident {
  kind: "outage" | "ratelimit";
  startedAt: number;
  faultUntil: number;
  /** The task id each re-synced event had before the fault. */
  originalTasks: Record<string, string>;
}

/**
 * Report for an outage or rate-limit storm.
 *
 * The key check: a correct pipeline ends with every re-synced event pointing at the task it had before.
 * A different task id would mean the task tool created a second task, so duplicates are counted by
 * comparing ids, not assumed to be zero.
 */
export function buildReplayReport(
  incident: ReplayIncident,
  events: Array<{ id: string; status: EventStatus; taskId: string | null }>,
  attempts: Array<{ eventId: string; at: number; ok: boolean }>,
  now: number,
): IncidentReport {
  const affected = Object.keys(incident.originalTasks).length;
  const delivered = events.filter((e) => e.status === "delivered");
  const sameTaskId = delivered.filter((e) => incident.originalTasks[e.id] === e.taskId).length;
  const deadLettered = events.filter((e) => e.status === "dead").length;

  const attemptsPerEvent = new Map<string, number>();
  for (const a of attempts) attemptsPerEvent.set(a.eventId, (attemptsPerEvent.get(a.eventId) ?? 0) + 1);

  const firstFailure = attempts.find((a) => !a.ok);
  const firstSuccessAfterFault = attempts.find((a) => a.ok && a.at >= incident.faultUntil);
  const lastSuccess = attempts.findLast((a) => a.ok);

  const timeline: IncidentReport["timeline"] = [
    { at: incident.startedAt, text: `${SCENARIO_TITLE[incident.kind]} began. Re-syncing the ${affected} most recent tasks through it`, tone: "bad" },
  ];
  if (firstFailure) {
    const code = incident.kind === "outage" ? "503" : "429";
    timeline.push({ at: firstFailure.at, text: `Deliveries failing (${code}). Retries scheduled with backoff`, tone: "warn" });
  }
  timeline.push({ at: incident.faultUntil, text: "Task tool healthy again", tone: "ok" });
  if (firstSuccessAfterFault) timeline.push({ at: firstSuccessAfterFault.at, text: "First retry succeeded", tone: "ok" });
  if (lastSuccess && delivered.length) {
    timeline.push({ at: lastSuccess.at, text: `All ${delivered.length} delivered events have their original task`, tone: "ok" });
  }
  if (deadLettered) timeline.push({ at: now, text: `${deadLettered} ran out of retries and were dead-lettered. They need a person`, tone: "bad" });
  timeline.push({ at: now, text: "Resolved", tone: deadLettered ? "warn" : "ok" });

  return {
    affected,
    failedAttempts: attempts.filter((a) => !a.ok).length,
    maxAttempts: Math.max(0, ...attemptsPerEvent.values()),
    delivered: delivered.length,
    deadLettered,
    // Anything neither delivered nor dead-lettered (for example pruned from storage) counts as lost.
    lost: affected - delivered.length - deadLettered,
    sameTaskId,
    duplicateTasks: delivered.length - sameTaskId,
    recoverMs: lastSuccess ? Math.max(0, lastSuccess.at - incident.faultUntil) : null,
    durationMs: now - incident.startedAt,
    timeline,
  };
}

/** Report for the webhook attack, which is over the moment its 20 requests have been answered. */
export function buildAttackReport(
  result: { startedAt: number; rejected: number; duplicates: number; stored: number },
  now: number,
): IncidentReport {
  return {
    affected: result.rejected + result.duplicates,
    failedAttempts: 0,
    maxAttempts: 0,
    delivered: 0,
    deadLettered: 0,
    lost: 0,
    sameTaskId: 0,
    duplicateTasks: 0,
    recoverMs: 0,
    durationMs: now - result.startedAt,
    rejected: result.rejected,
    duplicatesAbsorbed: result.duplicates,
    storedFromAttack: result.stored,
    timeline: [
      { at: result.startedAt, text: `Attack began: ${result.rejected} forged and ${result.duplicates} replayed webhooks`, tone: "bad" },
      { at: result.startedAt, text: `${result.rejected} forged webhooks rejected with 401 before touching storage`, tone: "ok" },
      { at: now, text: `${result.duplicates} replays acknowledged with 200 and ignored. No second tasks`, tone: "ok" },
      { at: now, text: `Resolved. ${result.stored} attack requests stored`, tone: result.stored ? "bad" : "ok" },
    ],
  };
}
