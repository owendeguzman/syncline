// Pure helpers for the dashboard's numbers, kept out of the Durable Object so they're easy to test.

/** Nearest-rank percentile of an ascending list. p is 0–100. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** Count timestamps into one bucket per minute, oldest first. The last bucket is the current minute. */
export function perMinute(timestamps: number[], now: number, minutes = 60): number[] {
  const buckets = new Array<number>(minutes).fill(0);
  const currentMinute = Math.floor(now / 60_000);
  for (const t of timestamps) {
    const age = currentMinute - Math.floor(t / 60_000);
    if (age >= 0 && age < minutes) buckets[minutes - 1 - age]++;
  }
  return buckets;
}

/** Share of successes, or null when there's nothing to measure (so the UI can say "no data" instead of 0%). */
export function successRate(attempts: Array<{ at: number; ok: boolean }>, from: number, to: number): number | null {
  const inWindow = attempts.filter((a) => a.at >= from && a.at < to);
  return inWindow.length ? inWindow.filter((a) => a.ok).length / inWindow.length : null;
}
