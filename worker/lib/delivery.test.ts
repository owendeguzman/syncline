import { describe, expect, it } from "vitest";
import { backoffDelay, isRetryable, MAX_ATTEMPTS, nextState } from "./delivery";

describe("backoff", () => {
  it("grows exponentially and is capped", () => {
    const max = () => 0.999999;
    expect(backoffDelay(1, max)).toBe(2_000);
    expect(backoffDelay(2, max)).toBe(4_000);
    expect(backoffDelay(3, max)).toBe(8_000);
    expect(backoffDelay(10, max)).toBe(30_000);
  });

  it("never retries instantly, even with zero jitter", () => {
    expect(backoffDelay(1, () => 0)).toBe(500);
  });
});

describe("retry rules", () => {
  it("retries rate limits, server errors and timeouts but not client errors", () => {
    expect([0, 408, 429, 500, 503].every(isRetryable)).toBe(true);
    expect([400, 401, 404, 422].some(isRetryable)).toBe(false);
  });
});

describe("delivery state machine", () => {
  const now = 1_000;
  const half = () => 0.5;

  it("marks a successful attempt as delivered", () => {
    expect(nextState(0, { ok: true, statusCode: 201 }, now)).toEqual({ status: "delivered", attempts: 1, nextAttemptAt: null });
  });

  it("schedules a retry after a retryable failure", () => {
    expect(nextState(0, { ok: false, statusCode: 503 }, now, half)).toEqual({ status: "retrying", attempts: 1, nextAttemptAt: 2_000 });
  });

  it("gives up straight away on a non-retryable failure", () => {
    expect(nextState(0, { ok: false, statusCode: 400 }, now).status).toBe("dead");
  });

  it(`dead-letters after ${MAX_ATTEMPTS} failed attempts`, () => {
    expect(nextState(MAX_ATTEMPTS - 2, { ok: false, statusCode: 429 }, now).status).toBe("retrying");
    expect(nextState(MAX_ATTEMPTS - 1, { ok: false, statusCode: 429 }, now).status).toBe("dead");
  });
});
