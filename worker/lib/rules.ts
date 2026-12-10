import type { InboundEvent, TaskPayload } from "./types";

/**
 * The routing rule engine. Rules run top to bottom and the first enabled match decides.
 * It's pure and dependency-free, so the browser runs the exact same code for the dry run
 * that the Worker runs for real events.
 *
 * Conditions are plain keyword lists, never user-supplied regular expressions:
 * the demo is public, and a regex from a stranger can hang the server (ReDoS).
 */

export interface RuleCondition {
  type: "any" | "issue" | "pr";
  author: "any" | "human" | "bot";
  draft: "any" | "draft" | "ready";
  /** Matches if any label contains any of these words (case-insensitive). Empty = no condition. */
  labelsInclude: string[];
  /** Matches if the title contains any of these words (case-insensitive). Empty = no condition. */
  titleIncludes: string[];
  /** Matches if the repo is one of these. Empty = any repo. */
  repos: string[];
}

export type RuleAction =
  | { action: "create"; priority: "high" | "normal"; dueInDays: number }
  | { action: "skip"; reason: string };

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  when: RuleCondition;
  then: RuleAction;
}

export type Routing = { rule: string; task: TaskPayload } | { rule: string; skip: string };

const ANY: RuleCondition = { type: "any", author: "any", draft: "any", labelsInclude: [], titleIncludes: [], repos: [] };

export const DEFAULT_RULES: Rule[] = [
  { id: "bots", name: "Skip bot activity", enabled: true, when: { ...ANY, author: "bot" }, then: { action: "skip", reason: "Opened by a bot. Automation handles these." } },
  { id: "drafts", name: "Skip draft pull requests", enabled: true, when: { ...ANY, type: "pr", draft: "draft" }, then: { action: "skip", reason: "Draft pull request. A review task is made once it's ready." } },
  { id: "urgent", name: "Urgent issues", enabled: true, when: { ...ANY, type: "issue", labelsInclude: ["bug", "regression", "crash", "security"] }, then: { action: "create", priority: "high", dueInDays: 1 } },
  { id: "review", name: "Review pull requests", enabled: true, when: { ...ANY, type: "pr" }, then: { action: "create", priority: "normal", dueInDays: 2 } },
  { id: "triage", name: "Triage issues", enabled: true, when: { ...ANY, type: "issue" }, then: { action: "create", priority: "normal", dueInDays: 3 } },
];

/** Used when no rule matches, so every event gets a clear outcome. */
const FALLBACK: RuleAction = { action: "create", priority: "normal", dueInDays: 3 };

const containsAny = (haystacks: string[], needles: string[]) =>
  needles.some((n) => haystacks.some((h) => h.toLowerCase().includes(n.toLowerCase())));

export function matches(rule: Rule, event: InboundEvent): boolean {
  const { when } = rule;
  const d = event.data;
  if (when.type === "issue" && event.type !== "issue.opened") return false;
  if (when.type === "pr" && event.type !== "pr.opened") return false;
  if (when.author === "bot" && !d.authorIsBot) return false;
  if (when.author === "human" && d.authorIsBot) return false;
  if (when.draft === "draft" && !(event.type === "pr.opened" && d.draft)) return false;
  if (when.draft === "ready" && event.type === "pr.opened" && d.draft) return false;
  if (when.labelsInclude.length && !containsAny(d.labels, when.labelsInclude)) return false;
  if (when.titleIncludes.length && !containsAny([d.title], when.titleIncludes)) return false;
  if (when.repos.length && !when.repos.some((r) => r.toLowerCase() === d.repo.toLowerCase())) return false;
  return true;
}

export function route(event: InboundEvent, rules: Rule[]): Routing {
  const rule = rules.find((r) => r.enabled && matches(r, event));
  const name = rule?.name ?? "No rule matched (default)";
  const then = rule?.then ?? FALLBACK;
  if (then.action === "skip") return { rule: name, skip: then.reason };

  const { repo, number, title, author, labels, url } = event.data;
  const isPr = event.type === "pr.opened";
  return {
    rule: name,
    task: {
      title: isPr ? `Review PR #${number}: ${title}` : `Triage #${number}: ${title}`,
      description: `@${author} opened ${isPr ? "a pull request" : "an issue"} in ${repo}${labels.length ? ` (labels: ${labels.join(", ")})` : ""}.`,
      dueInDays: then.dueInDays,
      priority: then.priority,
      link: url,
    },
  };
}

// ---------- Validation (rules arrive from the browser, so they're untrusted) ----------

const MAX_RULES = 12;

/**
 * Rule text is shown to every visitor, so characters that can hide or reorder text are removed:
 * C0/C1 control characters, zero-width and direction marks (U+200B-U+200F) and the bidi
 * embeddings, overrides and isolates (U+202A-U+202E, U+2066-U+2069).
 */
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
export const cleanText = (s: string, max: number) => s.replace(UNSAFE_CHARS, "").trim().slice(0, max);

const words = (v: unknown, max = 10) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => cleanText(x, 60)).filter(Boolean).slice(0, max) : [];
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

export function parseRules(input: unknown): Rule[] | null {
  if (!Array.isArray(input) || input.length > MAX_RULES) return null;
  const rules: Rule[] = [];
  for (const [i, raw] of input.entries()) {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    const when = (r.when ?? {}) as Record<string, unknown>;
    const then = (r.then ?? {}) as Record<string, unknown>;
    const cleanName = typeof r.name === "string" ? cleanText(r.name, 60) : "";
    const cleanReason = typeof then.reason === "string" ? cleanText(then.reason, 120) : "";
    const name = cleanName || `Rule ${i + 1}`;
    rules.push({
      id: typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : `rule-${i + 1}`,
      name,
      enabled: r.enabled !== false,
      when: {
        type: pick(when.type, ["any", "issue", "pr"] as const, "any"),
        author: pick(when.author, ["any", "human", "bot"] as const, "any"),
        draft: pick(when.draft, ["any", "draft", "ready"] as const, "any"),
        labelsInclude: words(when.labelsInclude),
        titleIncludes: words(when.titleIncludes),
        repos: words(when.repos, 20),
      },
      then:
        then.action === "skip"
          ? { action: "skip", reason: cleanReason || `Skipped by "${name}".` }
          : {
              action: "create",
              priority: pick(then.priority, ["high", "normal"] as const, "normal"),
              dueInDays: Math.min(30, Math.max(0, Math.round(Number(then.dueInDays) || 0))),
            },
    });
  }
  return rules;
}
