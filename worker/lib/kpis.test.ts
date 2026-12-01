import { describe, expect, it } from "vitest";
import { perMinute, percentile, successRate } from "./kpis";

describe("percentile", () => {
  it("uses nearest rank", () => {
    const values = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(percentile(values, 50)).toBe(500);
    expect(percentile(values, 95)).toBe(1000);
    expect(percentile([42], 95)).toBe(42);
  });

  it("returns null with no data", () => {
    expect(percentile([], 50)).toBeNull();
  });
});

describe("perMinute", () => {
  const now = 10 * 60_000 + 30_000; // 30 s into minute 10

  it("puts the current minute last and older minutes before it", () => {
    const buckets = perMinute([now, now - 5_000, now - 60_000], now, 5);
    expect(buckets).toEqual([0, 0, 0, 1, 2]);
  });

  it("ignores anything outside the window", () => {
    expect(perMinute([now - 10 * 60_000, now + 60_000], now, 5)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe("successRate", () => {
  const attempts = [
    { at: 1_000, ok: true },
    { at: 2_000, ok: false },
    { at: 3_000, ok: true },
    { at: 9_000, ok: false },
  ];

  it("measures only the given window", () => {
    expect(successRate(attempts, 0, 5_000)).toBeCloseTo(2 / 3);
    expect(successRate(attempts, 5_000, 10_000)).toBe(0);
  });

  it("returns null for an empty window rather than 0%", () => {
    expect(successRate(attempts, 20_000, 30_000)).toBeNull();
  });
});
