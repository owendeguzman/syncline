// Types shared by the Worker and the React app.

export type CrmEventType = "deal.won" | "deal.lost" | "contact.created";

/** A webhook event as the (simulated) CRM sends it. */
export interface CrmEvent {
  id: string;
  type: CrmEventType;
  occurredAt: string;
  data: {
    company: string;
    contact: string;
    amountDkk?: number;
  };
}

/** The task we create in the (simulated) task tool. */
export interface TaskPayload {
  title: string;
  description: string;
  dueInDays: number;
  priority: "high" | "normal";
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
  type: CrmEventType;
  receivedAt: number;
  status: EventStatus;
  attempts: number;
  nextAttemptAt: number | null;
  taskId: string | null;
  lastError: string | null;
  payload: CrmEvent;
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
  /** Median time from webhook received to task created, for delivered events. */
  medianDeliveryMs: number | null;
}

export type Health = "healthy" | "degraded" | "failing";

export interface HubSnapshot {
  health: Health;
  stats: HubStats;
  failureRate: number;
  events: EventRecord[];
  serverTime: number;
}
