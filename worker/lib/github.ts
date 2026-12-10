import type { InboundEvent } from "./types";

/** Public repos Syncline watches. Busy enough that something new turns up most minutes. */
export const WATCHED_REPOS = [
  "microsoft/vscode",
  "vercel/next.js",
  "facebook/react",
  "microsoft/TypeScript",
  "nodejs/node",
  "vuejs/core",
  "sveltejs/svelte",
  "angular/angular",
  "vitejs/vite",
  "tailwindlabs/tailwindcss",
  "cloudflare/workers-sdk",
  "denoland/deno",
];

const MAX_TITLE = 300;
/** Every stored event id: "gh_" and GitHub's numeric id. Webhooks, polls and the demo buttons all use this form. */
export const EVENT_ID = /^gh_\d{1,20}$/;

const clean = (s: unknown, max = 200) => (typeof s === "string" ? s.slice(0, max) : "");

/** Only ever store links that point at github.com, whatever the payload says. */
function safeUrl(value: unknown): string {
  return typeof value === "string" && value.startsWith("https://github.com/") ? value.slice(0, 300) : "https://github.com/";
}

function isBot(user: Record<string, unknown> | undefined): boolean {
  return user?.type === "Bot" || String(user?.login ?? "").endsWith("[bot]");
}

function labelsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((l) => clean((l as { name?: unknown })?.name, 50)).filter(Boolean).slice(0, 10) : [];
}

// ---------- Polling: the search API ----------

export function buildSearchUrl(repos: string[], since: Date): string {
  const q = `${repos.map((r) => `repo:${r}`).join(" ")} created:>=${since.toISOString().replace(/\.\d+Z$/, "Z")}`;
  const params = new URLSearchParams({ q, sort: "created", order: "desc", per_page: "30" });
  return `https://api.github.com/search/issues?${params}`;
}

/** Turn one search result (an issue or a pull request) into an InboundEvent. Returns null if it's malformed. */
export function fromSearchItem(item: unknown): InboundEvent | null {
  if (typeof item !== "object" || item === null) return null;
  const i = item as Record<string, unknown>;
  const user = i.user as Record<string, unknown> | undefined;
  const repoMatch = /repos\/([^/]+\/[^/]+)$/.exec(String(i.repository_url ?? ""));
  if (typeof i.id !== "number" || typeof i.number !== "number" || typeof i.title !== "string" || !repoMatch) return null;
  return {
    id: `gh_${i.id}`,
    type: "pull_request" in i ? "pr.opened" : "issue.opened",
    occurredAt: clean(i.created_at, 40),
    via: "poll",
    data: {
      repo: repoMatch[1],
      number: i.number,
      title: clean(i.title, MAX_TITLE),
      author: clean(user?.login, 60),
      authorIsBot: isBot(user),
      url: safeUrl(i.html_url),
      labels: labelsOf(i.labels),
      draft: i.draft === true,
    },
  };
}

// ---------- Webhooks: GitHub's `issues` and `pull_request` events ----------

/**
 * Turn a real GitHub webhook delivery into an InboundEvent.
 * Only "opened" actions are synced. Everything else returns null and is acknowledged without storing.
 */
export function fromWebhook(eventName: string | null, body: unknown): InboundEvent | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.action !== "opened") return null;
  const isPr = eventName === "pull_request";
  if (!isPr && eventName !== "issues") return null;

  const item = (isPr ? b.pull_request : b.issue) as Record<string, unknown> | undefined;
  const repo = (b.repository as Record<string, unknown> | undefined)?.full_name;
  const user = item?.user as Record<string, unknown> | undefined;
  if (!item || typeof item.id !== "number" || typeof item.number !== "number" || typeof item.title !== "string" || typeof repo !== "string") {
    return null;
  }
  return {
    // Issues and PRs share GitHub's id space, so a polled item and a webhook for it map to the same id.
    id: `gh_${item.id}`,
    type: isPr ? "pr.opened" : "issue.opened",
    occurredAt: clean(item.created_at, 40),
    via: "webhook",
    data: {
      repo: clean(repo, 140),
      number: item.number,
      title: clean(item.title, MAX_TITLE),
      author: clean(user?.login, 60),
      authorIsBot: isBot(user),
      url: safeUrl(item.html_url),
      labels: labelsOf(item.labels),
      draft: item.draft === true,
    },
  };
}

/** The reverse of fromWebhook, used by the demo's "resend" and "forged signature" buttons. */
export function toWebhook(event: InboundEvent): { eventName: string; body: unknown } {
  const { repo, number, title, author, authorIsBot, url, labels, draft } = event.data;
  const item = {
    id: Number(event.id.replace(/^gh_/, "")),
    number,
    title,
    html_url: url,
    created_at: event.occurredAt,
    user: { login: author, type: authorIsBot ? "Bot" : "User" },
    labels: labels.map((name) => ({ name })),
    ...(event.type === "pr.opened" ? { draft } : {}),
  };
  return event.type === "pr.opened"
    ? { eventName: "pull_request", body: { action: "opened", pull_request: item, repository: { full_name: repo } } }
    : { eventName: "issues", body: { action: "opened", issue: item, repository: { full_name: repo } } };
}
