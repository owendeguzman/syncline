import { SCENARIO_TITLE, type ReplayIncident } from "../lib/incident-report";
import type { Fault } from "../lib/mock-tasks-api";
import type { Incident, IncidentReport, ScenarioKind } from "../lib/types";
import { placeholders } from "./event-store";

const KEEP_INCIDENTS = 10;

type Row = Record<string, SqlStorageValue>;

/** An incident that hasn't been resolved yet (only one can be open at a time). */
export interface OpenIncident extends ReplayIncident {
  id: number;
  affected: string[];
  faultEnded: boolean;
}

/** Every SQL query about chaos-scenario incidents. */
export class IncidentStore {
  constructor(private sql: SqlStorage) {}

  open(): OpenIncident | null {
    const row = this.sql.exec("SELECT * FROM incidents WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 1").toArray()[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      kind: row.kind as "outage" | "ratelimit",
      startedAt: Number(row.started_at),
      faultUntil: Number(row.fault_until),
      faultEnded: Number(row.fault_ended) === 1,
      affected: JSON.parse(String(row.affected)) as string[],
      originalTasks: JSON.parse(String(row.original_tasks)) as Record<string, string>,
    };
  }

  /** The fault being injected right now, if a scenario is in its fault phase. */
  activeFault(now: number): Fault {
    const open = this.open();
    if (!open || open.faultEnded || now >= open.faultUntil) return null;
    return open.kind;
  }

  startReplay(kind: "outage" | "ratelimit", now: number, faultMs: number, originalTasks: Record<string, string>): void {
    this.sql.exec(
      "INSERT INTO incidents (kind, started_at, fault_until, affected, original_tasks) VALUES (?, ?, ?, ?, ?)",
      kind, now, now + faultMs, JSON.stringify(Object.keys(originalTasks)), JSON.stringify(originalTasks),
    );
  }

  markFaultEnded(id: number): void {
    this.sql.exec("UPDATE incidents SET fault_ended = 1 WHERE id = ?", id);
  }

  resolve(id: number, report: IncidentReport, now: number): void {
    this.sql.exec("UPDATE incidents SET resolved_at = ?, report = ? WHERE id = ?", now, JSON.stringify(report), id);
    this.prune();
  }

  /** The webhook attack is over as soon as it's recorded, so it's stored already resolved. */
  recordResolved(kind: ScenarioKind, startedAt: number, report: IncidentReport, now: number): void {
    this.sql.exec(
      "INSERT INTO incidents (kind, started_at, fault_ended, resolved_at, affected, original_tasks, report) VALUES (?, ?, 1, ?, '[]', '{}', ?)",
      kind, startedAt, now, JSON.stringify(report),
    );
    this.prune();
  }

  /** The newest incidents for the UI, with live progress for a running one. */
  list(): Incident[] {
    return this.sql
      .exec("SELECT * FROM incidents ORDER BY id DESC LIMIT ?", KEEP_INCIDENTS)
      .toArray()
      .map((row) => this.toIncident(row));
  }

  clear(): void {
    this.sql.exec("DELETE FROM incidents");
  }

  private prune(): void {
    this.sql.exec("DELETE FROM incidents WHERE id NOT IN (SELECT id FROM incidents ORDER BY id DESC LIMIT ?)", KEEP_INCIDENTS);
  }

  private toIncident(row: Row): Incident {
    const ids = JSON.parse(String(row.affected)) as string[];
    const report = row.report === null ? null : (JSON.parse(String(row.report)) as IncidentReport);
    const resolved = row.resolved_at !== null;
    return {
      id: Number(row.id),
      kind: row.kind as ScenarioKind,
      title: SCENARIO_TITLE[row.kind as ScenarioKind],
      startedAt: Number(row.started_at),
      faultUntil: row.fault_until === null ? null : Number(row.fault_until),
      resolvedAt: resolved ? Number(row.resolved_at) : null,
      status: resolved ? "resolved" : Number(row.fault_ended) === 1 ? "recovering" : "fault",
      affected: ids.length || report?.affected || 0,
      progress: this.progress(ids),
      report,
    };
  }

  private progress(ids: string[]): Incident["progress"] {
    const progress = { delivered: 0, retrying: 0, dead: 0 };
    if (ids.length === 0) return progress;
    for (const e of this.sql.exec(`SELECT status FROM events WHERE id IN (${placeholders(ids)})`, ...ids).toArray()) {
      if (e.status === "delivered") progress.delivered++;
      else if (e.status === "dead") progress.dead++;
      else progress.retrying++;
    }
    return progress;
  }
}
