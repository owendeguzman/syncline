import { describe, expect, it } from "vitest";
import { mapEventToTask } from "./mapping";
import type { InboundEvent } from "./types";

const issue: InboundEvent = {
  id: "gh_1",
  type: "issue.opened",
  occurredAt: "2026-12-01T10:00:00Z",
  via: "poll",
  data: {
    repo: "vitejs/vite",
    number: 42,
    title: "HMR breaks on save",
    author: "sara",
    authorIsBot: false,
    url: "https://github.com/vitejs/vite/issues/42",
    labels: [],
    draft: false,
  },
};
const pr: InboundEvent = { ...issue, type: "pr.opened" };

describe("routing GitHub activity to tasks", () => {
  it("turns a new issue into a triage task due in three days", () => {
    expect(mapEventToTask(issue)).toEqual({
      task: {
        title: "Triage #42: HMR breaks on save",
        description: "@sara opened an issue in vitejs/vite.",
        dueInDays: 3,
        priority: "normal",
        link: "https://github.com/vitejs/vite/issues/42",
      },
    });
  });

  it("makes bug and regression issues high priority, due tomorrow", () => {
    const result = mapEventToTask({ ...issue, data: { ...issue.data, labels: ["Type: Bug"] } });
    expect(result).toMatchObject({ task: { priority: "high", dueInDays: 1 } });
  });

  it("turns a ready pull request into a review task", () => {
    expect(mapEventToTask(pr)).toMatchObject({ task: { title: "Review PR #42: HMR breaks on save" } });
  });

  it("skips draft pull requests", () => {
    expect(mapEventToTask({ ...pr, data: { ...pr.data, draft: true } })).toHaveProperty("skip");
  });

  it("skips anything opened by a bot", () => {
    const result = mapEventToTask({ ...pr, data: { ...pr.data, author: "dependabot[bot]", authorIsBot: true } });
    expect(result).toEqual({ skip: "Opened by a bot (@dependabot[bot]). Automation handles these." });
  });
});
