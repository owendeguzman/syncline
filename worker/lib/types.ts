// Types shared by the Worker and the React app.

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
  /** Share of delivery attempts in the last 15 minutes that succeeded, 0–1. Null when there were none. */
  attemptSuccessRate: number | null;
  /** Median time from event received to task created, for delivered events. */
  medianDeliveryMs: number | null;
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

export interface HubSnapshot {
  health: Health;
  stats: HubStats;
  failureRate: number;
  source: SourceStatus;
  events: EventRecord[];
  serverTime: number;
}
