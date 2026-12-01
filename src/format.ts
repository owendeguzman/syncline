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
  "deal.won": "Deal won",
  "deal.lost": "Deal lost",
  "contact.created": "New contact",
} as const;
