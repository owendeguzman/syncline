// Small formatting helpers, so every screen writes times, durations and labels the same way.
// Times use en-GB (24-hour clock, like Denmark) and always come from the server clock (see useSnapshot).

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export const formatTime = (ms: number) => time.format(ms);

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function formatPercent(value: number | null): string {
  return value === null ? "–" : `${Math.round(value * 100)}%`;
}

export const STATUS_LABEL = {
  pending: "Sending",
  retrying: "Retrying",
  delivered: "Delivered",
  dead: "Dead-lettered",
  skipped: "Skipped",
} as const;

export const EVENT_LABEL = {
  "issue.opened": "Issue",
  "pr.opened": "Pull request",
} as const;

export function formatAgo(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  return `${Math.floor(s / 60)} min ago`;
}
