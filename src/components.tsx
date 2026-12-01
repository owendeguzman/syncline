import { useState } from "react";
import type { EventRecord, EventStatus, Health, HubSnapshot, SourceStatus } from "../worker/lib/types";
import type { SimulateKind } from "./api";
import { formatAgo, formatDuration, formatPercent, formatTime, STATUS_LABEL } from "./format";

export interface Message {
  text: string;
  tone: "ok" | "warn" | "error";
}

// ---------- Icons ----------

const PATHS = {
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01",
  code: "M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14",
  sync: "M5 9h12l-3-3M19 15H7l3 3",
  close: "M6 6l12 12M18 6L6 18",
  rules: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6l1-7z",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

// ---------- Health ----------

const HEALTH_TEXT: Record<Health, string> = {
  healthy: "All tasks syncing",
  degraded: "Syncing, with retries",
  failing: "Events need attention",
};

export function HealthPill({ health }: { health: Health | undefined }) {
  return (
    <p className={`health-pill health-${health ?? "healthy"}`} role="status">
      <span className="dot" aria-hidden="true" />
      {health ? HEALTH_TEXT[health] : "Connecting…"}
    </p>
  );
}

// ---------- KPIs ----------
// Stat tiles: label, value, a signed change against a named period, and a sparkline where it helps.

export function Kpis({ snapshot, onReview }: { snapshot: HubSnapshot | null; onReview: () => void }) {
  const s = snapshot?.stats;
  const rate = s?.successRate ?? null;
  const prev = s?.successRatePrevious ?? null;
  const deltaPts = rate !== null && prev !== null ? Math.round((rate - prev) * 100) : null;

  return (
    <section className="kpis" aria-label="Key numbers">
      <div className="kpi kpi-hero">
        <p className="kpi-label">Tasks created, last hour</p>
        <p className="kpi-value">{s ? s.tasksLastHour : "–"}</p>
        <Sparkline values={s?.tasksPerMinute ?? []} serverTime={snapshot?.serverTime ?? Date.now()} />
      </div>

      <div className="kpi">
        <p className="kpi-label">Delivery success, 15 min</p>
        <p className="kpi-value">{s ? formatPercent(rate) : "–"}</p>
        <p className={`kpi-delta${deltaPts === null ? "" : deltaPts > 0 ? " up" : deltaPts < 0 ? " down" : ""}`}>
          {deltaPts === null
            ? "No earlier attempts to compare"
            : deltaPts === 0
              ? "Same as the previous 15 min"
              : <><span aria-hidden="true">{deltaPts > 0 ? "▲" : "▼"}</span> {deltaPts > 0 ? "+" : "−"}{Math.abs(deltaPts)} pts vs previous 15 min</>}
        </p>
      </div>

      <div className="kpi">
        <p className="kpi-label">Time to task, typical</p>
        <p className="kpi-value">{s?.p50DeliveryMs != null ? formatDuration(s.p50DeliveryMs) : "–"}</p>
        <p className="kpi-delta">
          {s?.p95DeliveryMs != null ? <>95% within <strong>{formatDuration(s.p95DeliveryMs)}</strong></> : "No tasks in the last hour"}
        </p>
      </div>

      <div className={`kpi${s?.dead ? " kpi-alert" : ""}`}>
        <p className="kpi-label">Needs attention</p>
        <p className="kpi-value">{s ? s.dead : "–"}</p>
        {s?.dead ? (
          <button className="kpi-action" onClick={onReview}>Review dead letters</button>
        ) : (
          <p className="kpi-delta">Nothing dead-lettered</p>
        )}
      </div>

      <p className="kpi-strip">
        <span>In retry <strong>{s?.retrying ?? "–"}</strong></span>
        <span>Skipped by rules <strong>{s?.skipped ?? "–"}</strong></span>
        <span>Duplicates blocked <strong>{s?.duplicatesBlocked ?? "–"}</strong></span>
        <span>Forged requests stopped <strong>{s?.rejected ?? "–"}</strong></span>
        <span>Received <strong>{s?.received ?? "–"}</strong></span>
      </p>
    </section>
  );
}

const minuteFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Tasks per minute. Past minutes in a muted tone, the current minute in the accent. Hover a bar for its value. */
function Sparkline({ values, serverTime }: { values: number[]; serverTime: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = values.length || 60;
  const max = Math.max(1, ...values);
  const w = 240;
  const h = 40;
  const slot = w / n;
  const minuteOf = (i: number) => minuteFmt.format(serverTime - (n - 1 - i) * 60_000);

  return (
    <div className="spark">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img"
        aria-label={`Tasks per minute over the last hour. Busiest minute: ${max} tasks.`}
        onMouseLeave={() => setHover(null)}>
        {values.map((v, i) => {
          const bh = v === 0 ? 1 : Math.max(3, (v / max) * (h - 2));
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect className="spark-hit" x={i * slot} y={0} width={slot} height={h} />
              <rect className={`spark-bar${i === n - 1 ? " spark-now" : ""}${hover === i ? " spark-hover" : ""}${v === 0 ? " spark-zero" : ""}`}
                x={i * slot + 0.5} y={h - bh} width={Math.max(1, slot - 1.5)} height={bh} rx={1} />
            </g>
          );
        })}
      </svg>
      <p className="spark-caption" aria-live="polite">
        {hover === null ? "Per minute, last 60 min" : `${minuteOf(hover)} · ${values[hover]} ${values[hover] === 1 ? "task" : "tasks"}`}
      </p>
    </div>
  );
}

// ---------- Controls ----------

interface ControlsProps {
  busy: boolean;
  hasEvents: boolean;
  hasSelection: boolean;
  failureRate: number;
  source: SourceStatus | undefined;
  now: number;
  message: Message | null;
  onPoll: () => void;
  onSimulate: (kind: SimulateKind) => void;
  onFailureRate: (rate: number) => void;
  onReset: () => void;
}

export function Controls(props: ControlsProps) {
  const { busy, hasEvents, hasSelection, failureRate, source, now, message, onPoll, onSimulate, onFailureRate, onReset } = props;
  // While dragging, show the local value. Only send it to the server when the user lets go.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? failureRate;
  const commit = () => {
    if (draft === null) return;
    onFailureRate(draft);
    setDraft(null);
  };

  const nextIn = source?.nextPollAt ? Math.max(0, Math.ceil((source.nextPollAt - now) / 1000)) : null;

  return (
    <section className="card controls" aria-labelledby="source-title">
      <h2 id="source-title">Live source</h2>
      <div className="source">
        <p className="source-name">
          <span className={`dot ${source && !source.ok ? "dot-bad" : "dot-live"}`} aria-hidden="true" />
          New issues and PRs on GitHub
        </p>
        <details>
          <summary>{source?.repos.length ?? "–"} public repos</summary>
          <ul className="repo-list">
            {source?.repos.map((r) => (
              <li key={r}><a href={`https://github.com/${r}`} target="_blank" rel="noreferrer">{r}</a></li>
            ))}
          </ul>
        </details>
        <p className={`source-status${source && !source.ok ? " source-error" : ""}`} aria-live="polite">
          {!source || source.lastPollAt === null
            ? "Checking GitHub…"
            : <>Checked {formatAgo(source.lastPollAt, now)} · {source.lastResult}</>}
        </p>
        <div className="source-row">
          <button className="secondary" onClick={onPoll} disabled={busy}>Check now</button>
          <span className="hint">{nextIn === null ? "" : nextIn === 0 ? "Checking…" : `Next check in ${nextIn} s`}</span>
        </div>
      </div>

      <h2>Break things</h2>
      <div className="button-row">
        <button className="secondary" onClick={() => onSimulate("duplicate")} disabled={busy || !hasEvents}>
          Resend {hasSelection ? "selected" : "latest"} as webhook
        </button>
        <button className="secondary" onClick={() => onSimulate("bad-signature")} disabled={busy || !hasEvents}>Forged signature</button>
      </div>

      <div className="slider">
        <label htmlFor="failure-rate">
          Task tool failure rate <output htmlFor="failure-rate">{Math.round(shown * 100)}%</output>
        </label>
        <input
          id="failure-rate"
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(shown * 100)}
          onChange={(e) => setDraft(Number(e.target.value) / 100)}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <p className="hint">Failures are 429s, 500s, 503s and timeouts. Try 80%, click Check now, then set it back to 0% and watch the queue drain.</p>
      </div>

      <p className={`result${message ? ` result-${message.tone}` : ""}`} role="status" aria-live="polite">
        {message?.text ?? "Webhook responses show up here."}
      </p>

      <button className="link" onClick={onReset} disabled={busy}>Clear and start over</button>
    </section>
  );
}

// ---------- Event table ----------

interface TableProps {
  events: EventRecord[] | undefined;
  loaded: boolean;
  selectedId: string | null;
  now: number;
  onSelect: (id: string) => void;
  compact?: boolean;
}

export function EventTable({ events, loaded, selectedId, now, onSelect, compact }: TableProps) {
  if (loaded && events?.length === 0) {
    return <p className="empty">No events here yet. Send a webhook from the dashboard to start.</p>;
  }
  return (
    <div className="table-wrap">
      <table className={compact ? "compact" : undefined}>
        <thead>
          <tr>
            <th scope="col">Opened</th>
            <th scope="col" className="col-title">Issue or pull request</th>
            <th scope="col">Status</th>
            <th scope="col" className="num col-attempts">Tries</th>
            <th scope="col" className="col-result">Result</th>
          </tr>
        </thead>
        <tbody>
          {events?.map((event) => (
            <tr key={event.id} className={event.id === selectedId ? "selected" : undefined} onClick={() => onSelect(event.id)}>
              <td className="mono">{formatTime(Date.parse(event.payload.occurredAt) || event.receivedAt)}</td>
              <td className="col-title">
                {/* The click bubbles up to the row, so keyboard users get the same action through this button. */}
                <button className="row-button" aria-expanded={event.id === selectedId}>
                  <span className={`kind kind-${event.type === "pr.opened" ? "pr" : "issue"}`}>{event.type === "pr.opened" ? "PR" : "Issue"}</span>
                  <span className="title-text">{event.payload.data.title}</span>
                  <span className="visually-hidden">. Show details</span>
                </button>
                <span className="repo mono">{event.payload.data.repo}#{event.payload.data.number}</span>
              </td>
              <td><span className={`badge badge-${event.status}`}>{STATUS_LABEL[event.status]}</span></td>
              <td className="num mono col-attempts">{event.status === "skipped" ? "–" : event.history.length}</td>
              <td className="mono muted col-result"><span className="clip">{resultText(event, now)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function resultText(event: EventRecord, now: number): string {
  if (event.status === "delivered") return event.taskId ?? "";
  if (event.status === "retrying" && event.nextAttemptAt) {
    const s = Math.max(0, Math.ceil((event.nextAttemptAt - now) / 1000));
    return s === 0 ? "retrying now" : `next try in ${s} s`;
  }
  if (event.status === "dead") return event.lastError ?? "";
  // Just the first sentence of the skip rule, e.g. "Draft pull request". The drawer shows the rest.
  if (event.status === "skipped") return event.lastError?.split(". ")[0] ?? "skipped";
  return "";
}

// ---------- Status filter ----------

const FILTERS: Array<{ id: EventStatus | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "delivered", label: "Delivered" },
  { id: "retrying", label: "Retrying" },
  { id: "dead", label: "Dead-lettered" },
  { id: "skipped", label: "Skipped" },
];

export function StatusFilter({ value, onChange, snapshot }: { value: EventStatus | "all"; onChange: (v: EventStatus | "all") => void; snapshot: HubSnapshot | null }) {
  const count = (id: EventStatus | "all") =>
    snapshot?.events.filter((e) => id === "all" || e.status === id || (id === "retrying" && e.status === "pending")).length ?? 0;
  return (
    <div className="filters" role="group" aria-label="Filter by status">
      {FILTERS.map((f) => (
        <button key={f.id} className="chip" aria-pressed={value === f.id} onClick={() => onChange(f.id)}>
          {f.label} <span className="chip-count">{count(f.id)}</span>
        </button>
      ))}
    </div>
  );
}
