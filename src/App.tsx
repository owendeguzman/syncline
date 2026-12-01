import { useCallback, useEffect, useRef, useState } from "react";
import type { HubSnapshot } from "../worker/lib/types";
import { About } from "./About";
import { api, type SimulateKind } from "./api";
import { Controls, EventTable, HealthPill, Icon, Kpis, StatusFilter, type Message } from "./components";
import { PipelineMap } from "./PipelineMap";
import { IncidentsPage } from "./IncidentsPage";
import { RulesPage } from "./RulesPage";
import { EventDetail } from "./EventDetail";
import type { EventStatus } from "../worker/lib/types";

const POLL_MS = 1500;
export const REPO_URL = "https://github.com/owendeguzman/syncline";

type Route = "dashboard" | "events" | "rules" | "incidents" | "about";

const ROUTES: Array<{ id: Route; label: string; icon: Parameters<typeof Icon>[0]["name"] }> = [
  { id: "dashboard", label: "Pipeline", icon: "grid" },
  { id: "events", label: "Event log", icon: "list" },
  { id: "rules", label: "Rules", icon: "rules" },
  { id: "incidents", label: "Chaos", icon: "bolt" },
  { id: "about", label: "How it works", icon: "info" },
];

/** Tiny hash router: #/events, #/about. Hash routing needs no server config and survives a refresh. */
function useRoute(): Route {
  const read = (): Route => {
    const id = window.location.hash.replace(/^#\/?/, "");
    return ROUTES.some((r) => r.id === id) ? (id as Route) : "dashboard";
  };
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const onHash = () => setRoute(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return route;
}

export function App() {
  const route = useRoute();
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<EventStatus | "all">("all");
  const [now, setNow] = useState(Date.now());
  const clockOffset = useRef(0);
  const main = useRef<HTMLElement>(null);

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

  // Poll while the tab is visible. Simple, and good enough for a dashboard that changes every second or two.
  useEffect(() => {
    refresh();
    const poll = setInterval(() => document.visibilityState === "visible" && refresh(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  // Toasts disappear after a few seconds.
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  // New page: scroll the content area back to the top and name the page in the tab title.
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
    const label = ROUTES.find((r) => r.id === route)?.label;
    document.title = route === "dashboard" ? "Syncline" : `${label} · Syncline`;
  }, [route]);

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

  const selected = snapshot?.events.find((e) => e.id === selectedId) ?? null;
  const running = snapshot?.incidents.find((i) => i.status !== "resolved");
  const toggle = (id: string) => setSelectedId((current) => (current === id ? null : id));
  const filtered = snapshot?.events.filter((e) => filter === "all" || e.status === filter || (filter === "retrying" && e.status === "pending"));

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>

      <aside className="sidebar" aria-label="Main">
        <a className="brand" href="#/">
          <svg className="brand-mark" viewBox="0 0 28 20" aria-hidden="true">
            {/* A main line with a branch: the pipeline and the side exits on the map. */}
            <path d="M1 6h26" />
            <path d="M15 6v4a4 4 0 0 0 4 4h8" />
            <rect x="5" y="3" width="6" height="6" />
          </svg>
          <span>
            <span className="brand-name">Syncline</span>
            <span className="brand-sub">GitHub to task tool</span>
          </span>
        </a>
        <HealthPill health={snapshot?.health} />
        <nav className="nav" aria-label="Pages">
          {ROUTES.map((r) => (
            <a key={r.id} href={`#/${r.id === "dashboard" ? "" : r.id}`} className="nav-link" aria-current={route === r.id ? "page" : undefined}>
              <Icon name={r.icon} />
              <span>{r.label}</span>
              {r.id === "incidents" && running && <span className="nav-live" aria-label="Scenario running" />}
              {r.id === "events" && snapshot && snapshot.stats.dead > 0 && (
                <span className="nav-count" aria-label={`${snapshot.stats.dead} dead-lettered`}>{snapshot.stats.dead}</span>
              )}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <a className="nav-link" href={REPO_URL}><Icon name="code" /><span>Source code</span></a>
          <p>Built by Owen De Guzman</p>
        </div>
      </aside>

      <main id="main" ref={main} className={`main main-${route}`} tabIndex={-1}>
        {loadError && <p className="banner" role="alert">{loadError}. Retrying…</p>}

        {running && route !== "incidents" && (
          <a className="incident-banner" href="#/incidents">
            <span className="marker marker-bad" aria-hidden="true" />
            <strong>{running.title}</strong>
            <span>
              {running.status === "fault"
                ? `fault active, ${Math.max(0, Math.ceil(((running.faultUntil ?? now) - now) / 1000))} s left`
                : `recovering: ${running.progress.delivered} of ${running.affected} back`}
            </span>
            <span className="banner-link">View incident →</span>
          </a>
        )}

        {route === "dashboard" && (
          <>
            <header className="page-head">
              <div>
                <h1>Live pipeline</h1>
                <p className="lede">New issues and pull requests from {snapshot?.source.repos.length ?? 12} public GitHub repos, routed into a task tool that fails on purpose.</p>
              </div>
            </header>
            <Kpis snapshot={snapshot} onReview={() => { setFilter("dead"); window.location.hash = "#/events"; }} />
            <PipelineMap snapshot={snapshot} now={now} onSelect={toggle} />
            <div className="workspace">
              <Controls
                busy={busy}
                hasEvents={Boolean(snapshot?.events.length)}
                hasSelection={Boolean(selected)}
                failureRate={snapshot?.failureRate ?? 0.3}
                source={snapshot?.source}
                now={now}
                message={message}
                onPoll={() => run(async () => { const { result } = await api.poll(); setMessage({ text: `GitHub: ${result}`, tone: "ok" }); })}
                onSimulate={(kind) => simulate(kind, kind === "duplicate" ? selectedId ?? undefined : undefined)}
                onFailureRate={(rate) => run(() => api.setFailureRate(rate).then(() => undefined))}
                onReset={() => run(async () => { await api.reset(); setSelectedId(null); setMessage(null); })}
              />
              <section className="card panel" aria-labelledby="recent-title">
                <div className="panel-head">
                  <h2 id="recent-title">Live events</h2>
                  <a href="#/events">Full log</a>
                </div>
                <EventTable events={snapshot?.events.slice(0, 15)} loaded={Boolean(snapshot)} selectedId={selectedId} now={now} onSelect={toggle} compact />
              </section>
            </div>
          </>
        )}

        {route === "events" && (
          <>
            <header className="page-head">
              <div>
                <h1>Event log</h1>
                <p className="lede">The newest 50 events from GitHub. Select one to see the original data, the task it became and every delivery attempt.</p>
              </div>
            </header>
            <StatusFilter value={filter} onChange={setFilter} snapshot={snapshot} />
            <section className="card panel panel-fill" aria-label="Events">
              <EventTable events={filtered} loaded={Boolean(snapshot)} selectedId={selectedId} now={now} onSelect={toggle} />
            </section>
          </>
        )}

        {route === "rules" && (
          <RulesPage snapshot={snapshot} onSelectEvent={toggle}
            onPublished={(text) => { setMessage({ text, tone: "ok" }); refresh(); }} />
        )}

        {route === "incidents" && (
          <IncidentsPage snapshot={snapshot} now={now} busy={busy}
            onRun={(kind) => run(async () => { await api.runScenario(kind); })} />
        )}

        {route === "about" && <About />}
      </main>

      {/* Off the dashboard, action results show as a toast (the dashboard has its own result line). */}
      {message && route !== "dashboard" && (
        <p key={message.text} className={`toast result-${message.tone}`} role="status">{message.text}</p>
      )}

      <nav className="tabbar" aria-label="Pages">
        {ROUTES.map((r) => (
          <a key={r.id} href={`#/${r.id === "dashboard" ? "" : r.id}`} aria-current={route === r.id ? "page" : undefined}>
            <Icon name={r.icon} />
            <span>{r.label}</span>
          </a>
        ))}
      </nav>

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
