import { useCallback, useEffect, useRef, useState } from "react";
import type { HubSnapshot } from "../worker/lib/types";
import { api, type SimulateKind } from "./api";
import { EventDetail } from "./EventDetail";
import { EVENT_LABEL, formatDuration, formatPercent, formatTime, STATUS_LABEL } from "./format";

const POLL_MS = 1500;
const REPO_URL = "https://github.com/owendeguzman/syncline";

const HEALTH_TEXT = {
  healthy: "All tasks are syncing",
  degraded: "Syncing, with retries",
  failing: "Events need attention",
} as const;

export function App() {
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "warn" | "error" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [rate, setRate] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const clockOffset = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const next = await api.state();
      clockOffset.current = next.serverTime - Date.now();
      setSnapshot(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't reach the server");
    }
  }, []);

  // Poll while the tab is visible. Polling is simple and good enough for a dashboard that updates every second or two.
  useEffect(() => {
    refresh();
    const poll = setInterval(() => document.visibilityState === "visible" && refresh(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Something went wrong", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const simulate = (kind: SimulateKind, replayId?: string) =>
    run(async () => {
      const { status, body } = await api.simulate(kind, replayId);
      const text = `${status} · ${body.error ?? describeResult(body.result)}`;
      setMessage({ text, tone: status >= 400 ? "error" : body.result === "duplicate" ? "warn" : "ok" });
    });

  const failureRate = rate ?? snapshot?.failureRate ?? 0.3;
  const selected = snapshot?.events.find((e) => e.id === selectedId) ?? null;

  return (
    <div className="page">
      <header className="masthead">
        <div>
          <p className="eyebrow">Webhook sync demo</p>
          <h1>Syncline</h1>
          <p className="lede">
            A CRM sends signed webhooks. Syncline turns them into tasks in a flaky task tool, and retries, de-duplicates
            and dead-letters along the way. Break it on purpose and watch it recover.
          </p>
        </div>
        <nav className="masthead-links" aria-label="Project links">
          <a href={REPO_URL}>Source on GitHub</a>
          <a href={`${REPO_URL}#how-it-works`}>How it works</a>
        </nav>
      </header>

      <section className="health" aria-labelledby="health-title">
        <h2 id="health-title" className="visually-hidden">Pipeline health</h2>
        <div className="pipeline" aria-hidden="true">
          <span className="node">CRM</span>
          <span className="wire" />
          <span className="node node-core">Syncline</span>
          <span className={`wire wire-${snapshot?.health ?? "healthy"}`} />
          <span className="node">Task tool</span>
        </div>
        <p className={`health-pill health-${snapshot?.health ?? "healthy"}`} role="status">
          <span className="dot" aria-hidden="true" />
          {snapshot ? HEALTH_TEXT[snapshot.health] : "Connecting…"}
        </p>
      </section>

      {loadError && <p className="banner" role="alert">{loadError}. Retrying…</p>}

      <dl className="stats">
        <Stat label="Received" value={snapshot?.stats.received} />
        <Stat label="Delivered" value={snapshot?.stats.delivered} />
        <Stat label="In retry" value={snapshot?.stats.retrying} />
        <Stat label="Dead-lettered" value={snapshot?.stats.dead} tone={snapshot?.stats.dead ? "bad" : undefined} />
        <Stat label="Duplicates blocked" value={snapshot?.stats.duplicatesBlocked} />
        <Stat label="Success rate, 15 min" value={snapshot ? formatPercent(snapshot.stats.attemptSuccessRate) : undefined} />
        <Stat
          label="Median time to task"
          value={snapshot ? (snapshot.stats.medianDeliveryMs === null ? "–" : formatDuration(snapshot.stats.medianDeliveryMs)) : undefined}
        />
      </dl>

      <section className="controls card" aria-labelledby="controls-title">
        <h2 id="controls-title">Send webhooks</h2>
        <div className="button-row">
          <button onClick={() => simulate("deal.won")} disabled={busy}>Deal won</button>
          <button onClick={() => simulate("contact.created")} disabled={busy}>New contact</button>
          <button onClick={() => simulate("deal.lost")} disabled={busy}>Deal lost</button>
          <button onClick={() => simulate("burst")} disabled={busy}>Burst of 10</button>
        </div>

        <h2>Break things</h2>
        <div className="button-row">
          <button className="secondary" onClick={() => simulate("duplicate", selectedId ?? undefined)} disabled={busy || !snapshot?.events.length}>
            Resend {selected ? "selected" : "latest"} event
          </button>
          <button className="secondary" onClick={() => simulate("bad-signature")} disabled={busy}>Forged signature</button>
        </div>

        <div className="slider">
          <label htmlFor="failure-rate">
            Task tool failure rate <output htmlFor="failure-rate">{Math.round(failureRate * 100)}%</output>
          </label>
          <input
            id="failure-rate"
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(failureRate * 100)}
            onChange={(e) => setRate(Number(e.target.value) / 100)}
            onPointerUp={() => rate !== null && run(() => api.setFailureRate(rate).then(() => setRate(null)))}
            onKeyUp={() => rate !== null && run(() => api.setFailureRate(rate).then(() => setRate(null)))}
          />
          <p className="hint">Failures are 429s, 500s, 503s and timeouts. Try 80%, then set it back to 0% and watch the queue drain.</p>
        </div>

        <p className={`result${message ? ` result-${message.tone}` : ""}`} role="status" aria-live="polite">
          {message?.text ?? "Responses from the webhook endpoint show up here."}
        </p>

        <button
          className="link"
          onClick={() => run(async () => { await api.reset(); setSelectedId(null); setMessage(null); })}
          disabled={busy}
        >
          Clear demo data
        </button>
      </section>

      {selected && (
        <EventDetail
          event={selected}
          now={now}
          busy={busy}
          onClose={() => setSelectedId(null)}
          onRetry={() => run(async () => { await api.retry(selected.id); setMessage({ text: `Retrying ${selected.id}`, tone: "ok" }); })}
          onResend={() => simulate("duplicate", selected.id)}
        />
      )}

      <section className="log card" aria-labelledby="log-title">
        <h2 id="log-title">Event log</h2>
        {snapshot && snapshot.events.length === 0 ? (
          <p className="empty">No events yet. Send a webhook to start.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Received</th>
                  <th scope="col">Event</th>
                  <th scope="col">Company</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">Attempts</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {snapshot?.events.map((event) => (
                  <tr key={event.id} aria-selected={event.id === selectedId} className={event.id === selectedId ? "selected" : undefined}>
                    <td className="mono">{formatTime(event.receivedAt)}</td>
                    <td>
                      <button className="row-button" onClick={() => setSelectedId(event.id === selectedId ? null : event.id)}>
                        {EVENT_LABEL[event.type]}
                        <span className="visually-hidden">, {event.id}. Show details</span>
                      </button>
                    </td>
                    <td>{event.payload.data.company}</td>
                    <td><span className={`badge badge-${event.status}`}>{STATUS_LABEL[event.status]}</span></td>
                    <td className="num mono">{event.status === "skipped" ? "–" : event.history.length}</td>
                    <td className="mono muted">{resultText(event, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>


      <footer className="footer">
        Built by Owen De Guzman with React, TypeScript, Cloudflare Workers and Durable Objects.
      </footer>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string | undefined; tone?: "bad" }) {
  return (
    <div className={`stat${tone ? ` stat-${tone}` : ""}`}>
      <dt>{label}</dt>
      <dd>{value ?? "–"}</dd>
    </div>
  );
}

function describeResult(result: string | undefined): string {
  switch (result) {
    case "accepted": return "Accepted, creating task";
    case "duplicate": return "Duplicate ignored, no second task created";
    case "skipped": return "Accepted, but this event type isn't synced";
    default: return result ?? "Done";
  }
}

function resultText(event: HubSnapshot["events"][number], now: number): string {
  if (event.status === "delivered") return event.taskId ?? "";
  if (event.status === "retrying" && event.nextAttemptAt) {
    const s = Math.max(0, Math.ceil((event.nextAttemptAt - now) / 1000));
    return s === 0 ? "retrying now" : `next try in ${s} s`;
  }
  if (event.status === "dead") return event.lastError ?? "";
  if (event.status === "skipped") return "no task for this type";
  return "";
}
