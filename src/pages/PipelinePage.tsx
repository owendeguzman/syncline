import type { HubSnapshot } from "../../worker/lib/types";
import type { DemoActions } from "../App";
import { ControlPanel } from "../components/ControlPanel";
import { EventTable } from "../components/EventTable";
import { KpiReadout } from "../components/KpiReadout";
import { PipelineMap } from "../components/PipelineMap";
import type { Message } from "../lib/useActions";

interface Props {
  snapshot: HubSnapshot | null;
  now: number;
  busy: boolean;
  message: Message | null;
  selectedId: string | null;
  actions: DemoActions;
  onSelect: (id: string) => void;
  onReviewDeadLetters: () => void;
}

/**
 * The landing page, ordered by what a visitor needs first:
 * the numbers (is it working?), the map (what is it doing?), then the controls and the latest events.
 */
export function PipelinePage({ snapshot, now, busy, message, selectedId, actions, onSelect, onReviewDeadLetters }: Props) {
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Live pipeline</h1>
          <p className="lede">
            New issues and pull requests from {snapshot?.source.repos.length ?? 12} public GitHub repos, routed into a
            task tool that fails on purpose.
          </p>
        </div>
      </header>

      <KpiReadout snapshot={snapshot} onReview={onReviewDeadLetters} />
      <PipelineMap snapshot={snapshot} now={now} onSelect={onSelect} />

      <div className="workspace">
        <ControlPanel
          busy={busy}
          hasEvents={Boolean(snapshot?.events.length)}
          hasSelection={selectedId !== null}
          failureRate={snapshot?.failureRate ?? 0.3}
          source={snapshot?.source}
          now={now}
          message={message}
          onPoll={actions.poll}
          onSimulate={(kind) => actions.simulate(kind, kind === "duplicate" ? selectedId ?? undefined : undefined)}
          onFailureRate={actions.setFailureRate}
          onReset={actions.reset}
        />
        <section className="card panel" aria-labelledby="recent-title">
          <div className="panel-head">
            <h2 id="recent-title">Live events</h2>
            <a href="#/events">Full log</a>
          </div>
          <EventTable events={snapshot?.events.slice(0, 15)} loaded={snapshot !== null} selectedId={selectedId} now={now} onSelect={onSelect} compact />
        </section>
      </div>
    </>
  );
}
