import type { EventRecord } from "../../worker/lib/types";
import { formatTime, STATUS_LABEL } from "../lib/format";

/**
 * The events table, used on the pipeline page (short, `compact`) and the event log (full).
 *
 * Why the whole row is clickable but the title is the only button: mouse users get a big target,
 * while keyboard and screen-reader users get one clear, named control per row instead of six cells.
 * The button's click bubbles up to the row's handler, so both paths do the same thing.
 */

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
                <span className="repo">{event.payload.data.repo}#{event.payload.data.number}</span>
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
