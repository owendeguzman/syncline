import type { EventStatus, HubSnapshot } from "../../worker/lib/types";
import { EventTable } from "../components/EventTable";
import { StatusFilter } from "../components/StatusFilter";

export type StatusFilterValue = EventStatus | "all";

/** "Retrying" includes events about to make their first attempt ("pending"); to a reader they're the same. */
export function matchesFilter(status: EventStatus, filter: StatusFilterValue): boolean {
  return filter === "all" || status === filter || (filter === "retrying" && status === "pending");
}

interface Props {
  snapshot: HubSnapshot | null;
  now: number;
  selectedId: string | null;
  filter: StatusFilterValue;
  onFilter: (filter: StatusFilterValue) => void;
  onSelect: (id: string) => void;
}

export function EventLogPage({ snapshot, now, selectedId, filter, onFilter, onSelect }: Props) {
  const events = snapshot?.events.filter((e) => matchesFilter(e.status, filter));
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Event log</h1>
          <p className="lede">The newest 50 events from GitHub. Select one to see the original data, the task it became and every delivery attempt.</p>
        </div>
      </header>
      <StatusFilter value={filter} onChange={onFilter} snapshot={snapshot} />
      <section className="card panel panel-fill" aria-label="Events">
        <EventTable events={events} loaded={snapshot !== null} selectedId={selectedId} now={now} onSelect={onSelect} />
      </section>
    </>
  );
}
