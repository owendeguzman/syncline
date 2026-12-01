import type { HubSnapshot, Incident, ScenarioKind } from "../../worker/lib/types";
import { formatDuration, formatTime } from "../lib/format";

const SCENARIOS: Array<{ kind: ScenarioKind; title: string; body: string; proves: string }> = [
  {
    kind: "outage",
    title: "Task tool outage",
    body: "The task tool goes down for 20 seconds (every call gets a 503) while Syncline re-syncs the 12 most recent tasks through it.",
    proves: "Retries with backoff recover on their own, and every event keeps its original task. No duplicates, nothing lost.",
  },
  {
    kind: "ratelimit",
    title: "Rate-limit storm",
    body: "For 20 seconds the task tool answers every call with 429 Too Many Requests while the same re-sync runs.",
    proves: "Jittered backoff spreads the retries out instead of hammering an API that's asking for less traffic.",
  },
  {
    kind: "attack",
    title: "Webhook attack",
    body: "10 webhooks signed with guessed secrets, then 10 correctly signed replays of events Syncline already has.",
    proves: "Forged requests never reach storage, and replays are absorbed without creating a single extra task.",
  },
];

interface Props {
  snapshot: HubSnapshot | null;
  now: number;
  busy: boolean;
  onRun: (kind: ScenarioKind) => void;
}

export function ChaosPage({ snapshot, now, busy, onRun }: Props) {
  const incidents = snapshot?.incidents ?? [];
  const running = incidents.find((i) => i.status !== "resolved");
  const resolved = incidents.filter((i) => i.status === "resolved");

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Chaos scenarios</h1>
          <p className="lede">
            Break something on purpose and Syncline writes the incident report: what failed, how it recovered,
            and proof that no task was duplicated or lost.
          </p>
        </div>
      </header>

      <ol className="scenario-list" aria-label="Scenarios">
        {SCENARIOS.map((s) => (
          <li key={s.kind} className="scenario-row">
            <div className="scenario-what">
              <h2>{s.title}</h2>
              <p>{s.body}</p>
            </div>
            <p className="scenario-proves">{s.proves}</p>
            <button className="secondary" onClick={() => onRun(s.kind)} disabled={busy || Boolean(running)}>
              {running?.kind === s.kind ? "Running…" : "Run"}
            </button>
          </li>
        ))}
      </ol>

      {running && <LiveIncident incident={running} now={now} />}

      <section aria-labelledby="reports-title" className="reports">
        <h2 id="reports-title">Incident reports</h2>
        {resolved.length === 0 ? (
          <p className="muted">No incidents yet. Run a scenario above. Reports appear here once Syncline has recovered.</p>
        ) : (
          resolved.map((i) => <Report key={i.id} incident={i} />)
        )}
      </section>
    </>
  );
}

function LiveIncident({ incident, now }: { incident: Incident; now: number }) {
  const { delivered, retrying, dead } = incident.progress;
  const total = Math.max(1, incident.affected);
  const left = incident.faultUntil ? Math.max(0, Math.ceil((incident.faultUntil - now) / 1000)) : 0;
  return (
    <section className="card live-incident" aria-live="polite">
      <div className="live-head">
        <span className="marker marker-bad" aria-hidden="true" />
        <h2>{incident.title}</h2>
        <span className={`badge ${incident.status === "fault" ? "badge-dead" : "badge-retrying"}`}>
          {incident.status === "fault" ? `Fault active · ${left} s left` : "Recovering"}
        </span>
      </div>
      <div className="meter" role="img" aria-label={`${delivered} delivered, ${retrying} retrying, ${dead} dead-lettered of ${incident.affected}`}>
        {delivered > 0 && <span className="meter-ok" style={{ width: `${(delivered / total) * 100}%` }} />}
        {retrying > 0 && <span className="meter-warn" style={{ width: `${(retrying / total) * 100}%` }} />}
        {dead > 0 && <span className="meter-bad" style={{ width: `${(dead / total) * 100}%` }} />}
      </div>
      <p className="live-legend">
        <span><i className="dot-ok" /> {delivered} delivered</span>
        <span><i className="dot-warn" /> {retrying} retrying</span>
        <span><i className="dot-bad" /> {dead} dead-lettered</span>
        <span className="muted">of {incident.affected} re-synced events. Watch them on the dashboard's pipeline map.</span>
      </p>
    </section>
  );
}

function Report({ incident }: { incident: Incident }) {
  const r = incident.report;
  if (!r) return null;
  const attack = incident.kind === "attack";
  const clean = attack ? r.storedFromAttack === 0 : r.lost === 0 && r.duplicateTasks === 0 && r.deadLettered === 0;

  return (
    <article className="card report">
      <header className="report-head">
        <div>
          <h3 className="report-title">{incident.title} <span className="muted">#{incident.id}</span></h3>
          <p className="muted">{formatTime(incident.startedAt)} · lasted {formatDuration(r.durationMs)}</p>
        </div>
        <span className={`badge ${clean ? "badge-delivered" : "badge-dead"}`}>{clean ? "Resolved, no impact" : "Resolved, needs follow-up"}</span>
      </header>

      <dl className="report-numbers">
        {attack ? (
          <>
            <Num label="Forged, rejected" value={r.rejected ?? 0} />
            <Num label="Replays absorbed" value={r.duplicatesAbsorbed ?? 0} />
            <Num label="Stored from attack" value={r.storedFromAttack ?? 0} good={(r.storedFromAttack ?? 0) === 0} />
          </>
        ) : (
          <>
            <Num label="Events affected" value={r.affected} />
            <Num label="Failed attempts" value={r.failedAttempts} />
            <Num label="Recovered after fault" value={r.recoverMs === null ? "–" : formatDuration(r.recoverMs)} />
            <Num label="Duplicate tasks" value={r.duplicateTasks} good={r.duplicateTasks === 0} />
            <Num label="Lost" value={r.lost} good={r.lost === 0} />
            <Num label="Dead-lettered" value={r.deadLettered} good={r.deadLettered === 0} />
          </>
        )}
      </dl>

      {!attack && (
        <p className="report-proof">
          {r.sameTaskId === r.delivered && r.delivered > 0 ? "✓ " : ""}
          {r.sameTaskId} of {r.delivered} delivered events kept their original task ID. Most attempts for one event: {r.maxAttempts}.
        </p>
      )}

      <ol className="incident-timeline">
        {r.timeline.map((t, i) => (
          <li key={i} className={t.tone ? `tl-${t.tone}` : undefined}>
            <span className="mono">{formatTime(t.at)}</span>
            <span>{t.text}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}

function Num({ label, value, good }: { label: string; value: number | string; good?: boolean }) {
  return (
    <div className={good === undefined ? undefined : good ? "num-good" : "num-bad"}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
