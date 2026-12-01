import type { EventStatus, HubSnapshot } from "../../worker/lib/types";
import { matchesFilter } from "../pages/EventLogPage";

/** Filter buttons for the event log. They're toggle buttons (aria-pressed), each showing how many events it would show. */

const FILTERS: Array<{ id: EventStatus | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "delivered", label: "Delivered" },
  { id: "retrying", label: "Retrying" },
  { id: "dead", label: "Dead-lettered" },
  { id: "skipped", label: "Skipped" },
];

export function StatusFilter({ value, onChange, snapshot }: { value: EventStatus | "all"; onChange: (v: EventStatus | "all") => void; snapshot: HubSnapshot | null }) {
  const count = (id: EventStatus | "all") => snapshot?.events.filter((e) => matchesFilter(e.status, id)).length ?? 0;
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
