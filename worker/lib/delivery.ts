import type { EventStatus } from "./types";

export const MAX_ATTEMPTS = 8;
const BASE_DELAY_MS = 2_000;
const MAX_DELAY_MS = 30_000;

/**
 * Exponential backoff with "full jitter": wait a random time between 0 and the capped exponential delay.
 * Jitter spreads retries out so a recovering API isn't hit by every failed event at the same moment.
 * `random` is injectable so tests are deterministic.
 */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
  // Keep a small floor so a retry never fires instantly.
  return Math.max(500, Math.round(cap * random()));
}

/** Status codes worth retrying. A 400 won't fix itself, so retrying it just wastes calls. */
export function isRetryable(statusCode: number): boolean {
  return statusCode === 0 || statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

export interface DeliveryState {
  status: EventStatus;
  attempts: number;
  nextAttemptAt: number | null;
}

/** The state machine: given the outcome of one delivery attempt, what happens to the event next. */
export function nextState(
  attemptsSoFar: number,
  outcome: { ok: boolean; statusCode: number },
  now: number,
  random: () => number = Math.random,
): DeliveryState {
  const attempts = attemptsSoFar + 1;
  if (outcome.ok) return { status: "delivered", attempts, nextAttemptAt: null };
  if (!isRetryable(outcome.statusCode) || attempts >= MAX_ATTEMPTS) {
    return { status: "dead", attempts, nextAttemptAt: null };
  }
  return { status: "retrying", attempts, nextAttemptAt: now + backoffDelay(attempts, random) };
}
