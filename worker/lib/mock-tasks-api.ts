import type { TaskPayload } from "./types";

/**
 * A stand-in for a real task tool's API (think ClickUp or Asana), run in-process so the demo needs no accounts.
 * It behaves like a flaky real API: random 429s, 5xx errors and timeouts, at a rate you control from the UI.
 * It honours an Idempotency-Key, like Stripe-style APIs do: sending the same key twice returns the original task
 * instead of creating a duplicate. That matters when a request succeeded but our side never saw the response.
 */

export interface TaskStore {
  findByKey(key: string): string | null;
  insert(key: string, id: string, task: TaskPayload, now: number): void;
}

export interface MockResponse {
  statusCode: number;
  taskId: string | null;
  error: string | null;
}

const FAILURES: Array<{ statusCode: number; error: string }> = [
  { statusCode: 429, error: "429 Too Many Requests: rate limit hit" },
  { statusCode: 503, error: "503 Service Unavailable" },
  { statusCode: 500, error: "500 Internal Server Error" },
  { statusCode: 0, error: "Timed out after 5000 ms" },
];

/** A scripted fault from a chaos scenario: the whole API is down, or it rate-limits every call. */
export type Fault = "outage" | "ratelimit" | null;

export function createTask(
  store: TaskStore,
  task: TaskPayload,
  idempotencyKey: string,
  failureRate: number,
  now: number,
  random: () => number = Math.random,
  fault: Fault = null,
): MockResponse {
  // A server that's down or throttling can't look anything up, so faults come before the idempotency check.
  if (fault === "outage") return { statusCode: 503, taskId: null, error: "503 Service Unavailable (outage)" };
  if (fault === "ratelimit") return { statusCode: 429, taskId: null, error: "429 Too Many Requests (rate-limit storm)" };
  if (!task.title.trim()) return { statusCode: 400, taskId: null, error: "400 Bad Request: title is required" };

  if (random() < failureRate) {
    const failure = FAILURES[Math.floor(random() * FAILURES.length)];
    return { statusCode: failure.statusCode, taskId: null, error: failure.error };
  }

  const existing = store.findByKey(idempotencyKey);
  if (existing) return { statusCode: 200, taskId: existing, error: null };

  const id = `TSK-${Math.floor(random() * 90_000 + 10_000)}`;
  store.insert(idempotencyKey, id, task, now);
  return { statusCode: 201, taskId: id, error: null };
}
