import { describe, expect, it } from "vitest";
import { buildAttackReport, buildReplayReport, type ReplayIncident } from "./incident-report";

const incident: ReplayIncident = {
  kind: "outage",
  startedAt: 1_000,
  faultUntil: 21_000,
  originalTasks: { a: "TSK-1", b: "TSK-2", c: "TSK-3" },
};

const attempts = [
  { eventId: "a", at: 1_000, ok: false },
  { eventId: "b", at: 1_000, ok: false },
  { eventId: "c", at: 1_000, ok: false },
  { eventId: "a", at: 22_000, ok: true },
  { eventId: "b", at: 25_000, ok: true },
  { eventId: "c", at: 30_000, ok: true },
];

describe("replay incident report", () => {
  it("reports a clean recovery: every event kept its original task", () => {
    const events = [
      { id: "a", status: "delivered" as const, taskId: "TSK-1" },
      { id: "b", status: "delivered" as const, taskId: "TSK-2" },
      { id: "c", status: "delivered" as const, taskId: "TSK-3" },
    ];
    const report = buildReplayReport(incident, events, attempts, 31_000);
    expect(report).toMatchObject({
      affected: 3,
      failedAttempts: 3,
      maxAttempts: 2,
      delivered: 3,
      sameTaskId: 3,
      duplicateTasks: 0,
      lost: 0,
      deadLettered: 0,
      recoverMs: 9_000, // last success at 30 s, fault ended at 21 s
    });
    expect(report.timeline.at(-1)).toMatchObject({ text: "Resolved", tone: "ok" });
  });

  it("counts a changed task id as a duplicate task, instead of assuming there are none", () => {
    const events = [
      { id: "a", status: "delivered" as const, taskId: "TSK-1" },
      { id: "b", status: "delivered" as const, taskId: "TSK-999" },
      { id: "c", status: "delivered" as const, taskId: "TSK-3" },
    ];
    expect(buildReplayReport(incident, events, attempts, 31_000).duplicateTasks).toBe(1);
  });

  it("reports dead letters, and counts events that disappeared as lost", () => {
    const events = [
      { id: "a", status: "delivered" as const, taskId: "TSK-1" },
      { id: "b", status: "dead" as const, taskId: null },
    ];
    const report = buildReplayReport(incident, events, attempts, 31_000);
    expect(report.deadLettered).toBe(1);
    expect(report.lost).toBe(1);
    expect(report.timeline.at(-1)).toMatchObject({ tone: "warn" });
  });
});

describe("attack report", () => {
  it("records what was rejected, absorbed and stored", () => {
    const report = buildAttackReport({ startedAt: 0, rejected: 10, duplicates: 10, stored: 0 }, 40);
    expect(report).toMatchObject({ rejected: 10, duplicatesAbsorbed: 10, storedFromAttack: 0, durationMs: 40 });
    expect(report.timeline.at(-1)).toMatchObject({ tone: "ok" });
  });
});
