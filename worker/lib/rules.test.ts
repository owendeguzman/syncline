import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, parseRules, route, type Rule } from "./rules";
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
const withData = (e: InboundEvent, data: Partial<InboundEvent["data"]>) => ({ ...e, data: { ...e.data, ...data } });

describe("default rules", () => {
  it("turns a new issue into a triage task due in three days", () => {
    expect(route(issue, DEFAULT_RULES)).toEqual({
      rule: "Triage issues",
      task: {
        title: "Triage #42: HMR breaks on save",
        description: "@sara opened an issue in vitejs/vite.",
        dueInDays: 3,
        priority: "normal",
        link: "https://github.com/vitejs/vite/issues/42",
      },
    });
  });

  it("makes bug issues urgent: high priority, due tomorrow (labels match case-insensitively)", () => {
    expect(route(withData(issue, { labels: ["Type: Bug"] }), DEFAULT_RULES)).toMatchObject({
      rule: "Urgent issues",
      task: { priority: "high", dueInDays: 1 },
    });
  });

  it("turns a ready pull request into a review task", () => {
    expect(route(pr, DEFAULT_RULES)).toMatchObject({ rule: "Review pull requests", task: { title: "Review PR #42: HMR breaks on save" } });
  });

  it("skips drafts and bots", () => {
    expect(route(withData(pr, { draft: true }), DEFAULT_RULES)).toHaveProperty("skip");
    expect(route(withData(pr, { authorIsBot: true }), DEFAULT_RULES)).toMatchObject({ rule: "Skip bot activity" });
  });
});

describe("rule engine", () => {
  const vipRepo: Rule = {
    id: "vip",
    name: "React is always urgent",
    enabled: true,
    when: { type: "any", author: "any", draft: "any", labelsInclude: [], titleIncludes: [], repos: ["facebook/react"] },
    then: { action: "create", priority: "high", dueInDays: 1 },
  };

  it("uses the first matching rule, so order matters", () => {
    const reactIssue = withData(issue, { repo: "facebook/react" });
    expect(route(reactIssue, [vipRepo, ...DEFAULT_RULES]).rule).toBe("React is always urgent");
    expect(route(reactIssue, [...DEFAULT_RULES, vipRepo]).rule).toBe("Triage issues");
  });

  it("ignores disabled rules", () => {
    const rules = DEFAULT_RULES.map((r) => (r.id === "drafts" ? { ...r, enabled: false } : r));
    expect(route(withData(pr, { draft: true }), rules)).toMatchObject({ rule: "Review pull requests" });
  });

  it("matches title keywords", () => {
    const docs: Rule = { ...vipRepo, name: "Skip docs", when: { ...vipRepo.when, repos: [], titleIncludes: ["docs"] }, then: { action: "skip", reason: "Docs only" } };
    expect(route(withData(pr, { title: "docs: fix typo" }), [docs])).toEqual({ rule: "Skip docs", skip: "Docs only" });
  });

  it("falls back to a normal task when nothing matches", () => {
    expect(route(issue, [])).toMatchObject({ rule: "No rule matched (default)", task: { priority: "normal", dueInDays: 3 } });
  });
});

describe("parsing rules from the browser", () => {
  it("accepts the defaults unchanged", () => {
    expect(parseRules(JSON.parse(JSON.stringify(DEFAULT_RULES)))).toEqual(DEFAULT_RULES);
  });

  it("clamps and cleans bad values instead of trusting them", () => {
    const [rule] = parseRules([{ id: "x y!", name: "", when: { type: "nope", labelsInclude: ["  bug ", 5, ""] }, then: { action: "create", dueInDays: 999 } }])!;
    expect(rule.id).toBe("rule-1");
    expect(rule.name).toBe("Rule 1");
    expect(rule.when.type).toBe("any");
    expect(rule.when.labelsInclude).toEqual(["bug"]);
    expect(rule.then).toEqual({ action: "create", priority: "normal", dueInDays: 30 });
  });

  it("rejects too many rules and non-arrays", () => {
    expect(parseRules(new Array(13).fill({}))).toBeNull();
    expect(parseRules({})).toBeNull();
  });
});

describe("parseRules strips characters that hide or reorder text", () => {
  it("removes bidi overrides, isolates, zero-width marks and control characters", () => {
    const [rule] = parseRules([
      {
        name: "Safe‮txt.exe⁦ rule​\u0007",
        when: { titleIncludes: ["bu‏g", "‪‬"] },
        then: { action: "skip", reason: "Because\u0000 ⁩\u009Fno‍" },
      },
    ])!;
    expect(rule.name).toBe("Safetxt.exe rule");
    expect(rule.when.titleIncludes).toEqual(["bug"]);
    expect(rule.then).toEqual({ action: "skip", reason: "Because no" });
  });

  it("falls back to defaults when nothing is left after stripping", () => {
    const [rule] = parseRules([{ name: "‮​", then: { action: "skip", reason: "⁦⁩" } }])!;
    expect(rule.name).toBe("Rule 1");
    expect(rule.then).toEqual({ action: "skip", reason: 'Skipped by "Rule 1".' });
  });
});
