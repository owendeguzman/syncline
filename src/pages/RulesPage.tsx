import { useEffect, useMemo, useState } from "react";
import { matches, route, type Rule, type RuleCondition } from "../../worker/lib/rules";
import type { EventRecord, HubSnapshot } from "../../worker/lib/types";
import { api } from "../lib/api";
import { Icon } from "../components/Icon";

/**
 * The rule editor. Changes are a draft until published. While you edit, the draft is run against the last
 * 50 real events in the browser, with the same rule engine the server uses, so the preview can't drift.
 */

type Outcome = { kind: "task"; priority: "high" | "normal"; dueInDays: number } | { kind: "skip"; reason: string };

function currentOutcome(e: EventRecord): Outcome {
  return e.task
    ? { kind: "task", priority: e.task.priority, dueInDays: e.task.dueInDays }
    : { kind: "skip", reason: e.lastError ?? "Skipped" };
}

function describe(o: Outcome): string {
  if (o.kind === "skip") return "Skipped";
  return `${o.priority === "high" ? "High" : "Normal"}, due in ${o.dueInDays} ${o.dueInDays === 1 ? "day" : "days"}`;
}

const sameOutcome = (a: Outcome, b: Outcome) =>
  a.kind === b.kind && (a.kind === "skip" || (b.kind === "task" && a.priority === b.priority && a.dueInDays === b.dueInDays));

const newRule = (n: number): Rule => ({
  id: `rule-${Date.now().toString(36)}`,
  name: `New rule ${n}`,
  enabled: true,
  when: { type: "any", author: "any", draft: "any", labelsInclude: [], titleIncludes: [], repos: [] },
  then: { action: "create", priority: "normal", dueInDays: 3 },
});

interface Props {
  snapshot: HubSnapshot | null;
  onPublished: (message: string) => void;
  onSelectEvent: (id: string) => void;
}

export function RulesPage({ snapshot, onPublished, onSelectEvent }: Props) {
  const published = snapshot?.rules;
  const [draft, setDraft] = useState<Rule[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rules = draft ?? published ?? [];
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(published);

  // Warn before leaving the page with unpublished changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const edit = (next: Rule[]) => setDraft(next);
  const update = (i: number, patch: Partial<Rule>) => edit(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateWhen = (i: number, patch: Partial<RuleCondition>) => update(i, { when: { ...rules[i].when, ...patch } });
  const move = (i: number, by: -1 | 1) => {
    const next = [...rules];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    edit(next);
  };

  // ---------- Dry run ----------
  const events = snapshot?.events ?? [];
  const dry = useMemo(() => {
    const hits = new Map<string, number>();
    const changes: Array<{ event: EventRecord; before: Outcome; after: Outcome; rule: string }> = [];
    for (const e of events) {
      const first = rules.find((r) => r.enabled && matches(r, e.payload));
      if (first) hits.set(first.id, (hits.get(first.id) ?? 0) + 1);
      const routed = route(e.payload, rules);
      const after: Outcome = "task" in routed
        ? { kind: "task", priority: routed.task.priority, dueInDays: routed.task.dueInDays }
        : { kind: "skip", reason: routed.skip };
      const before = currentOutcome(e);
      if (!sameOutcome(before, after)) changes.push({ event: e, before, after, rule: routed.rule });
    }
    const count = (f: (c: (typeof changes)[number]) => boolean) => changes.filter(f).length;
    return {
      hits,
      changes,
      toSkip: count((c) => c.before.kind === "task" && c.after.kind === "skip"),
      toTask: count((c) => c.before.kind === "skip" && c.after.kind === "task"),
      reprioritised: count((c) => c.before.kind === "task" && c.after.kind === "task"),
    };
  }, [events, rules]);

  async function publish() {
    setSaving(true);
    setError(null);
    try {
      await api.setRules(rules);
      setDraft(null);
      onPublished("Rules published. They apply to new events from now on.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't publish");
    } finally {
      setSaving(false);
    }
  }

  async function resetDefaults() {
    setSaving(true);
    try {
      await api.resetRules();
      setDraft(null);
      onPublished("Rules reset to the defaults.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Routing rules</h1>
          <p className="lede">
            Rules run top to bottom and the first match decides. Edit freely: nothing changes until you publish,
            and the panel shows what your draft would do to the last {events.length} real events.
          </p>
        </div>
      </header>

      <div className="rules-layout">
        <ol className="rules">
          {rules.map((rule, i) => (
            <li key={rule.id} className={`card rule${rule.enabled ? "" : " rule-off"}`}>
              <div className="rule-head">
                <span className="rule-order" aria-hidden="true">{i + 1}</span>
                <input className="rule-name" aria-label="Rule name" value={rule.name} maxLength={60}
                  onChange={(e) => update(i, { name: e.target.value })} />
                <span className="rule-hits" title="How many of the last events this rule decides">
                  {dry.hits.get(rule.id) ?? 0} of {events.length}
                </span>
                <label className="switch">
                  <input type="checkbox" checked={rule.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} />
                  <span className="visually-hidden">Rule enabled</span>
                </label>
                <div className="rule-tools">
                  <button className="icon-button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${rule.name} up`}><Icon name="up" /></button>
                  <button className="icon-button" onClick={() => move(i, 1)} disabled={i === rules.length - 1} aria-label={`Move ${rule.name} down`}><Icon name="down" /></button>
                  <button className="icon-button" onClick={() => edit(rules.filter((_, j) => j !== i))} aria-label={`Delete ${rule.name}`}><Icon name="trash" /></button>
                </div>
              </div>

              <div className="rule-body">
                <p className="rule-kw">When</p>
                <div className="rule-fields">
                  <Select label="Type" value={rule.when.type} onChange={(v) => updateWhen(i, { type: v })}
                    options={[["any", "Issue or PR"], ["issue", "Issue"], ["pr", "Pull request"]]} />
                  <Select label="Opened by" value={rule.when.author} onChange={(v) => updateWhen(i, { author: v })}
                    options={[["any", "Anyone"], ["human", "A person"], ["bot", "A bot"]]} />
                  <Select label="Draft" value={rule.when.draft} onChange={(v) => updateWhen(i, { draft: v })}
                    options={[["any", "Either"], ["draft", "Draft"], ["ready", "Ready"]]} />
                  <ListInput label="Label contains" placeholder="any label" value={rule.when.labelsInclude} onChange={(v) => updateWhen(i, { labelsInclude: v })} />
                  <ListInput label="Title contains" placeholder="any title" value={rule.when.titleIncludes} onChange={(v) => updateWhen(i, { titleIncludes: v })} />
                  <ListInput label="Repo is" placeholder="any repo" value={rule.when.repos} onChange={(v) => updateWhen(i, { repos: v })}
                    suggestions={snapshot?.source.repos} />
                </div>

                <p className="rule-kw">Then</p>
                <div className="rule-fields">
                  <Select label="Action" value={rule.then.action}
                    onChange={(v) => update(i, { then: v === "skip" ? { action: "skip", reason: "Skipped by rule" } : { action: "create", priority: "normal", dueInDays: 3 } })}
                    options={[["create", "Create a task"], ["skip", "Skip"]]} />
                  {rule.then.action === "create" ? (
                    <>
                      <Select label="Priority" value={rule.then.priority}
                        onChange={(v) => update(i, { then: { action: "create", priority: v, dueInDays: rule.then.action === "create" ? rule.then.dueInDays : 3 } })}
                        options={[["normal", "Normal"], ["high", "High"]]} />
                      <label className="field">
                        <span>Due in days</span>
                        <input type="number" min={0} max={30} value={rule.then.dueInDays}
                          onChange={(e) => update(i, { then: { action: "create", priority: rule.then.action === "create" ? rule.then.priority : "normal", dueInDays: Math.min(30, Math.max(0, Number(e.target.value) || 0)) } })} />
                      </label>
                    </>
                  ) : (
                    <label className="field field-wide">
                      <span>Reason shown on the event</span>
                      <input value={rule.then.reason} maxLength={120} onChange={(e) => update(i, { then: { action: "skip", reason: e.target.value } })} />
                    </label>
                  )}
                </div>
              </div>
            </li>
          ))}
          <li>
            <button className="secondary add-rule" onClick={() => edit([...rules, newRule(rules.length + 1)])} disabled={rules.length >= 12}>
              + Add rule
            </button>
            <p className="hint">Events no rule matches become a normal task, due in 3 days.</p>
          </li>
        </ol>

        <aside className="card dryrun" aria-labelledby="dryrun-title">
          <h2 id="dryrun-title">Dry run</h2>
          <p className="hint">Your {dirty ? "draft" : "published rules"} against the last {events.length} real events.</p>

          <div className="dry-stats">
            <p><strong>{dry.changes.length}</strong> would change</p>
            <p><strong>{dry.toSkip}</strong> task → skipped</p>
            <p><strong>{dry.toTask}</strong> skipped → task</p>
            <p><strong>{dry.reprioritised}</strong> new priority or due date</p>
          </div>

          {dry.changes.length === 0 ? (
            <p className="dry-empty">
              {dirty ? "No changes. Your draft routes these events exactly as they were routed." : "Edit a rule to see what would change."}
            </p>
          ) : (
            <ul className="dry-list">
              {dry.changes.slice(0, 30).map(({ event, before, after, rule }) => (
                <li key={event.id}>
                  <button className="dry-item" onClick={() => onSelectEvent(event.id)}>
                    <span className="dry-title">{event.payload.data.title}</span>
                    <span className="mono muted">{event.payload.data.repo}#{event.payload.data.number}</span>
                    <span className="dry-change">
                      <span className="was">{describe(before)}</span>
                      <span aria-hidden="true"> → </span>
                      <span className="visually-hidden"> becomes </span>
                      <span className={after.kind === "skip" ? "now-skip" : "now"}>{describe(after)}</span>
                    </span>
                    <span className="muted dry-rule">by “{rule}”</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {error && <p className="result result-error" role="alert">{error}</p>}
          <div className="dry-actions">
            <button onClick={publish} disabled={!dirty || saving}>Publish rules</button>
            <button className="secondary" onClick={() => setDraft(null)} disabled={!dirty || saving}>Discard</button>
          </div>
          <p className="hint">Publishing affects new events only. Tasks that already exist aren't changed.</p>
          <button className="link" onClick={resetDefaults} disabled={saving}>Reset to the default rules</button>
        </aside>
      </div>
    </>
  );
}

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

/** Comma-separated words. Kept as text while typing, turned into a list when you leave the field. */
function ListInput({ label, value, placeholder, suggestions, onChange }: { label: string; value: string[]; placeholder: string; suggestions?: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value.join(", "));
  }, [value, focused]);
  const listId = suggestions ? `sugg-${label.replace(/\W/g, "")}` : undefined;
  const commit = (t: string) => onChange(t.split(",").map((w) => w.trim()).filter(Boolean));
  return (
    <label className="field field-wide">
      <span>{label}</span>
      <input value={text} placeholder={placeholder} list={listId}
        onFocus={() => setFocused(true)}
        onChange={(e) => { setText(e.target.value); commit(e.target.value); }}
        onBlur={() => { setFocused(false); setText(value.join(", ")); }} />
      {suggestions && <datalist id={listId}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>}
    </label>
  );
}
