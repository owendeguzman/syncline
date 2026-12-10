import { buildSearchUrl, fromSearchItem, WATCHED_REPOS } from "../lib/github";
import type { InboundEvent } from "../lib/types";

export const POLL_EVERY_MS = 60_000;

export type PollOutcome =
  | { ok: true; events: InboundEvent[]; rateLimitRemaining: number | null }
  | { ok: false; message: string; retryAt: number; rateLimitRemaining: number | null };

/**
 * One request to GitHub's search API for new issues and PRs in the watched repos since `since`.
 * It fetches and parses, nothing else: storing the results is the caller's job.
 *
 * Why the search API: one request covers all 12 repos. The per-repo events API would need 12 requests
 * per poll, and the unauthenticated limit is 60 an hour.
 */
export async function fetchNewEvents(since: Date, token: string | undefined, now: number): Promise<PollOutcome> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "syncline-demo",
    "x-github-api-version": "2022-11-28",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(buildSearchUrl(WATCHED_REPOS, since), { headers });
  } catch (err) {
    // The poll result is shown to every visitor, so it gets a fixed message. The detail goes to the logs.
    console.error("GitHub poll failed", err);
    return { ok: false, message: "Couldn't reach GitHub", retryAt: now + POLL_EVERY_MS * 2, rateLimitRemaining: null };
  }

  const remaining = res.headers.get("x-ratelimit-remaining");
  const rateLimitRemaining = remaining === null ? null : Number(remaining);

  if (!res.ok) {
    // On a rate limit, wait until the time GitHub says the window resets, instead of hammering it.
    const limited = res.status === 403 || res.status === 429;
    const resetAt = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
    return {
      ok: false,
      message: limited ? "GitHub rate limit reached, waiting for it to reset" : `GitHub answered ${res.status}`,
      retryAt: limited && resetAt > now ? resetAt + 1_000 : now + POLL_EVERY_MS * 2,
      rateLimitRemaining,
    };
  }

  const body = (await res.json().catch(() => ({}))) as { items?: unknown[] };
  const events = (body.items ?? [])
    .map(fromSearchItem)
    .filter((e): e is InboundEvent => e !== null)
    // GitHub returns newest first. Oldest first means events are stored in the order they happened.
    .reverse();
  return { ok: true, events, rateLimitRemaining };
}
