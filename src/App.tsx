import { useEffect, useRef, useState } from "react";
import type { ScenarioKind } from "../worker/lib/types";
import { EventDrawer } from "./components/EventDrawer";
import { IncidentBanner } from "./components/IncidentBanner";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { api, type SimulateKind } from "./lib/api";
import { useActions } from "./lib/useActions";
import { ROUTES, useHashRoute } from "./lib/useHashRoute";
import { useSnapshot } from "./lib/useSnapshot";
import { AboutPage } from "./pages/AboutPage";
import { ChaosPage } from "./pages/ChaosPage";
import { EventLogPage, type StatusFilterValue } from "./pages/EventLogPage";
import { PipelinePage } from "./pages/PipelinePage";
import { RulesPage } from "./pages/RulesPage";

/** Every button that changes something on the server. Pages get these instead of calling the API directly. */
export type DemoActions = ReturnType<typeof useDemoActions>;

/**
 * The app shell: navigation, the current page, the event drawer and the toast.
 *
 * Why the state lives here and not in a store library: there's one piece of server data (the snapshot)
 * and three bits of UI state (selected event, event-log filter, messages). Passing them down as props
 * keeps every component's inputs visible at a glance.
 */
export function App() {
  const route = useHashRoute();
  const { snapshot, loadError, now, refresh } = useSnapshot();
  const { busy, message, setMessage, run } = useActions(refresh);
  const actions = useDemoActions(run, setMessage);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilterValue>("all");
  const main = useRef<HTMLElement>(null);

  // A new page starts at the top, and the browser tab says which page it is.
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
    const label = ROUTES.find((r) => r.id === route)?.label;
    document.title = route === "pipeline" ? "Syncline" : `${label} · Syncline`;
  }, [route]);

  const selected = snapshot?.events.find((e) => e.id === selectedId) ?? null;
  const runningIncident = snapshot?.incidents.find((i) => i.status !== "resolved");
  const toggleSelected = (id: string) => setSelectedId((current) => (current === id ? null : id));

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <Sidebar route={route} snapshot={snapshot} />

      <main id="main" ref={main} className={`main main-${route}`} tabIndex={-1}>
        {loadError && <p className="banner" role="alert">{loadError}. Retrying…</p>}
        {runningIncident && route !== "chaos" && <IncidentBanner incident={runningIncident} now={now} />}

        {route === "pipeline" && (
          <PipelinePage
            snapshot={snapshot}
            now={now}
            busy={busy}
            message={message}
            selectedId={selectedId}
            actions={actions}
            onSelect={toggleSelected}
            onReviewDeadLetters={() => {
              setFilter("dead");
              window.location.hash = "#/events";
            }}
          />
        )}
        {route === "events" && (
          <EventLogPage snapshot={snapshot} now={now} selectedId={selectedId} filter={filter} onFilter={setFilter} onSelect={toggleSelected} />
        )}
        {route === "rules" && (
          <RulesPage
            snapshot={snapshot}
            onSelectEvent={toggleSelected}
            onPublished={(text) => {
              setMessage({ text, tone: "ok" });
              refresh();
            }}
          />
        )}
        {route === "chaos" && <ChaosPage snapshot={snapshot} now={now} busy={busy} onRun={actions.runScenario} />}
        {route === "about" && <AboutPage />}
      </main>

      {/* The pipeline page shows results in its control panel; other pages show them as a toast. */}
      {message && route !== "pipeline" && (
        <p key={message.text} className={`toast result-${message.tone}`} role="status">{message.text}</p>
      )}

      <TabBar route={route} />

      {selected && (
        <EventDrawer
          event={selected}
          now={now}
          busy={busy}
          onClose={() => setSelectedId(null)}
          onRetry={() => actions.retry(selected.id)}
          onResend={() => actions.simulate("duplicate", selected.id)}
        />
      )}
    </div>
  );
}

/** The API calls behind every button, each wrapped by `run` (busy state, error message, refresh). */
function useDemoActions(
  run: (action: () => Promise<void>) => Promise<void>,
  setMessage: (m: { text: string; tone: "ok" | "warn" | "error" }) => void,
) {
  return {
    poll: () =>
      run(async () => {
        const { result } = await api.poll();
        setMessage({ text: `GitHub: ${result}`, tone: "ok" });
      }),

    simulate: (kind: SimulateKind, replayId?: string) =>
      run(async () => {
        const { status, body } = await api.simulate(kind, replayId);
        const tone = status >= 400 ? "error" : body.result === "duplicate" ? "warn" : "ok";
        setMessage({ text: `${status} · ${body.error ?? describeWebhookResult(body.result)}`, tone });
      }),

    setFailureRate: (rate: number) => run(() => api.setFailureRate(rate).then(() => undefined)),
    reset: () => run(() => api.reset().then(() => undefined)),

    retry: (id: string) =>
      run(async () => {
        await api.retry(id);
        setMessage({ text: `Retrying ${id}`, tone: "ok" });
      }),

    runScenario: (kind: ScenarioKind) => run(() => api.runScenario(kind).then(() => undefined)),
  };
}

/** Webhook responses in plain words, for the result line. */
function describeWebhookResult(result: string | undefined): string {
  switch (result) {
    case "accepted": return "Accepted, creating task";
    case "duplicate": return "Duplicate ignored, no second task created";
    case "skipped": return "Accepted, but the rules skip this one";
    default: return result ?? "Done";
  }
}
