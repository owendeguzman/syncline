import { describe, expect, it } from "vitest";
import { buildSearchUrl, EVENT_ID, fromSearchItem, fromWebhook, toWebhook } from "./github";

const searchItem = {
  id: 6722134787,
  number: 14102,
  title: "fix(runtime-vapor): pause tracking when invoking directives",
  html_url: "https://github.com/vuejs/core/pull/14102",
  repository_url: "https://api.github.com/repos/vuejs/core",
  created_at: "2026-12-01T13:59:15Z",
  user: { login: "amstedy", type: "User" },
  labels: [{ name: "scope: vapor" }],
  draft: false,
  pull_request: { url: "…" },
};

describe("GitHub search results", () => {
  it("builds one query for all watched repos", () => {
    const url = new URL(buildSearchUrl(["a/b", "c/d"], new Date("2026-12-01T10:00:00.123Z")));
    expect(url.searchParams.get("q")).toBe("repo:a/b repo:c/d created:>=2026-12-01T10:00:00Z");
    expect(url.searchParams.get("sort")).toBe("created");
  });

  it("converts a pull request", () => {
    expect(fromSearchItem(searchItem)).toEqual({
      id: "gh_6722134787",
      type: "pr.opened",
      occurredAt: "2026-12-01T13:59:15Z",
      via: "poll",
      data: {
        repo: "vuejs/core",
        number: 14102,
        title: searchItem.title,
        author: "amstedy",
        authorIsBot: false,
        url: searchItem.html_url,
        labels: ["scope: vapor"],
        draft: false,
      },
    });
  });

  it("tells issues from pull requests", () => {
    const { pull_request: _, ...issue } = searchItem;
    expect(fromSearchItem(issue)?.type).toBe("issue.opened");
  });

  it("recognises bots", () => {
    expect(fromSearchItem({ ...searchItem, user: { login: "renovate[bot]", type: "Bot" } })?.data.authorIsBot).toBe(true);
  });

  it("never stores a link that isn't on github.com", () => {
    expect(fromSearchItem({ ...searchItem, html_url: "https://evil.example/x" })?.data.url).toBe("https://github.com/");
  });

  it("drops malformed items", () => {
    expect(fromSearchItem({ id: "x" })).toBeNull();
    expect(fromSearchItem(null)).toBeNull();
  });
});

describe("GitHub webhooks", () => {
  const event = fromSearchItem(searchItem)!;

  it("round-trips: a polled event rebuilt as a webhook maps back to the same event", () => {
    const { eventName, body } = toWebhook(event);
    expect(eventName).toBe("pull_request");
    expect(fromWebhook(eventName, body)).toEqual({ ...event, via: "webhook" });
  });

  it("gives a webhook and a poll for the same item the same id, so it's only synced once", () => {
    const { eventName, body } = toWebhook(event);
    expect(fromWebhook(eventName, body)?.id).toBe(event.id);
  });

  it("ignores actions other than opened, and other event types", () => {
    const { body } = toWebhook(event);
    expect(fromWebhook("pull_request", { ...(body as object), action: "closed" })).toBeNull();
    expect(fromWebhook("push", body)).toBeNull();
  });
});

describe("EVENT_ID", () => {
  it("accepts the ids Syncline stores and refuses anything else", () => {
    expect(EVENT_ID.test("gh_123456789")).toBe(true);
    for (const bad of ["gh_", "gh_12a", "%E0%A4%A", "gh_1%2F", "../gh_1", "x".repeat(50)]) expect(EVENT_ID.test(bad)).toBe(false);
  });
});
