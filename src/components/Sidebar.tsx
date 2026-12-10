import type { HubSnapshot } from "../../worker/lib/types";
import { hrefFor, ROUTES, type Route } from "../lib/useHashRoute";
import { HealthSignal } from "./HealthSignal";
import { Icon } from "./Icon";

export const REPO_URL = "https://github.com/owendeguzman/syncline";

/** Left-hand navigation on desktop. On phones the same element is a compact top bar (see styles.css). */
export function Sidebar({ route, snapshot }: { route: Route; snapshot: HubSnapshot | null }) {
  const scenarioRunning = snapshot?.incidents.some((i) => i.status !== "resolved");
  const dead = snapshot?.stats.dead ?? 0;

  return (
    <aside className="sidebar" aria-label="Main">
      <a className="brand" href="#/">
        <svg className="brand-mark" viewBox="0 0 28 20" aria-hidden="true">
          {/* A main line with a branch off it: the pipeline and its side exits, as drawn on the map. */}
          <path d="M1 6h26" />
          <path d="M15 6v4a4 4 0 0 0 4 4h8" />
          <rect x="5" y="3" width="6" height="6" />
        </svg>
        <span>
          <span className="brand-name">Syncline</span>
          <span className="brand-sub">GitHub to task tool</span>
        </span>
      </a>

      <HealthSignal health={snapshot?.health} />

      <nav className="nav" aria-label="Pages">
        {ROUTES.map((r) => (
          <a key={r.id} href={hrefFor(r.id)} className="nav-link" aria-current={route === r.id ? "page" : undefined}>
            <Icon name={r.icon} />
            <span>{r.label}</span>
            {r.id === "chaos" && scenarioRunning && <span className="nav-live" aria-label="Scenario running" />}
            {r.id === "events" && dead > 0 && <span className="nav-count" aria-label={`${dead} dead-lettered`}>{dead}</span>}
          </a>
        ))}
      </nav>

      <div className="sidebar-foot">
        <a className="nav-link" href={REPO_URL}><Icon name="code" /><span>Source code</span></a>
        <a className="nav-link" href="/privacy"><Icon name="shield" /><span>Privacy</span></a>
        <p>Built by Owen De Guzman</p>
      </div>
    </aside>
  );
}
