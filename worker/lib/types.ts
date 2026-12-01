// Types shared by the Worker and the React app.

import type { Rule } from "./rules";

export type InboundEventType = "issue.opened" | "pr.opened";

/** One new issue or pull request on GitHub, in the shape Syncline stores it. */
export interface InboundEvent {
  /** Stable id (`gh_<GitHub id>`), so the same issue arriving twice is recognised as a duplicate. */
  id: string;
  type: InboundEventType;
  occurredAt: string;
  via: "poll" | "webhook";
  data: {
    repo: string;
    number: number;
    title: string;
    author: string;
    authorIsBot: boolean;
    url: string;
    labels: string[];
    draft: boolean;
  };
}

/** The task we create in the (simulated) task tool. */
export interface TaskPayload {
  title: string;
  description: string;
  dueInDays: number;
  priority: "high" | "normal";
  link: string;
}

export type EventStatus = "pending" | "retrying" | "delivered" | "dead" | "skipped";

export interface Attempt {
  n: number;
  at: number;
  ok: boolean;
  statusCode: number;
  error: string | null;
  durationMs: number;
}

export interface EventRecord {
  id: string;
  type: InboundEventType;
  receivedAt: number;
  status: EventStatus;
  attempts: number;
  nextAttemptAt: number | null;
  taskId: string | null;
  /** Last delivery error, or for skipped events the rule that skipped it. */
  lastError: string | null;
  payload: InboundEvent;
  task: TaskPayload | null;
  history: Attempt[];
}

export interface HubStats {
  received: number;
  delivered: number;
  retrying: number;
  dead: number;
  skipped: number;
  duplicatesBlocked: number;
  /** Forged or unsigned webhooks turned away at the door. */
  rejected: number;
  /** Tasks created per minute over the last 60 minutes, oldest first. */
  tasksPerMinute: number[];
  tasksLastHour: number;
  /** Share of delivery attempts that succeeded in the last 15 minutes, and in the 15 before that. Null = no attempts. */
  successRate: number | null;
  successRatePrevious: number | null;
  /** Time from event received to task created, last hour: typical (p50) and worst 5% (p95). */
  p50DeliveryMs: number | null;
  p95DeliveryMs: number | null;
}

export type Health = "healthy" | "degraded" | "failing";

export interface SourceStatus {
  repos: string[];
  lastPollAt: number | null;
  nextPollAt: number | null;
  /** Human-readable result of the last poll, e.g. "3 new, 9 already seen". */
  lastResult: string | null;
  ok: boolean;
  rateLimitRemaining: number | null;
}

export type ScenarioKind = "outage" | "ratelimit" | "attack";

export interface IncidentReport {
  /** Events caught up in the incident. */
  affected: number;
  failedAttempts: number;
  /** Most attempts any single event needed. */
  maxAttempts: number;
  delivered: number;
  deadLettered: number;
  /** Events neither delivered nor dead-lettered when the report was written. Should always be 0. */
  lost: number;
  /** Re-synced events that kept the exact task id they had before. Proves no duplicate tasks. */
  sameTaskId: number;
  duplicateTasks: number;
  /** From the end of the fault until the last affected event was delivered. */
  recoverMs: number | null;
  durationMs: number;
  // Webhook attack only
  rejected?: number;
  duplicatesAbsorbed?: number;
  storedFromAttack?: number;
  timeline: Array<{ at: number; text: string; tone?: "bad" | "ok" | "warn" }>;
}

export interface Incident {
  id: number;
  kind: ScenarioKind;
  title: string;
  startedAt: number;
  faultUntil: number | null;
  resolvedAt: number | null;
  status: "fault" | "recovering" | "resolved";
  affected: number;
  progress: { delivered: number; retrying: number; dead: number };
  report: IncidentReport | null;
}

export interface HubSnapshot {
  health: Health;
  stats: HubStats;
  failureRate: number;
  source: SourceStatus;
  rules: Rule[];
  incidents: Incident[];
  events: EventRecord[];
  serverTime: number;
}
