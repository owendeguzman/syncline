import { useEffect, useRef } from "react";
import type { EventRecord } from "../../worker/lib/types";
import { Icon } from "./Icon";
import { EVENT_LABEL, formatDuration, formatTime, STATUS_LABEL } from "../lib/format";

interface Props {
  event: EventRecord;
  now: number;
  busy: boolean;
  onClose: () => void;
  onRetry: () => void;
  onResend: () => void;
}

/** Slide-over drawer on desktop, full-screen sheet on phones. */
export function EventDrawer({ event, now, busy, onClose, onRetry, onResend }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<Element | null>(null);

  // Remember what had focus, so closing the drawer puts keyboard users back where they were.
  useEffect(() => {
    returnFocus.current = document.activeElement;
    return () => (returnFocus.current as HTMLElement | null)?.focus?.();
  }, []);

  useEffect(() => {
    heading.current?.focus();
  }, [event.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="detail-title">
        <div className="drawer-head">
          <div>
            <h2 id="detail-title" ref={heading} tabIndex={-1}>
              {event.payload.data.title}
            </h2>
            <p className="mono muted">
              {EVENT_LABEL[event.type]} · {event.payload.data.repo}#{event.payload.data.number} · @{event.payload.data.author}
            </p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close details">
            <Icon name="close" />
          </button>
        </div>

        <div className="drawer-body">
          <div className="detail-status">
            <span className={`badge badge-${event.status}`}>{STATUS_LABEL[event.status]}</span>
            {event.taskId && <span className="mono">Task {event.taskId}</span>}
            <span className="muted">
              Opened {formatTime(Date.parse(event.payload.occurredAt) || event.receivedAt)}, received {formatTime(event.receivedAt)} via {event.payload.via === "poll" ? "polling" : "webhook"}
            </span>
            <a className="gh-link" href={event.payload.data.url} target="_blank" rel="noreferrer">Open on GitHub ↗</a>
          </div>

          <div className="detail-actions">
            {event.status === "dead" && <button onClick={onRetry} disabled={busy}>Retry delivery</button>}
            <button className="secondary" onClick={onResend} disabled={busy}>Resend this webhook</button>
          </div>

          {event.history.length > 0 && (
            <>
              <h3>Delivery attempts</h3>
              <ol className="timeline">
                {event.history.map((a) => (
                  <li key={a.n} className={a.ok ? "ok" : "fail"}>
                    <span className="mono">#{a.n} · {formatTime(a.at)}</span>
                    <span className="mono">{a.statusCode === 0 ? "timeout" : a.statusCode}</span>
                    <span>{a.ok ? "Task created" : a.error}</span>
                    <span className="mono muted">{formatDuration(a.durationMs)}</span>
                  </li>
                ))}
                {event.status === "retrying" && event.nextAttemptAt && (
                  <li className="next">
                    <span className="mono">#{event.history.length + 1}</span>
                    <span />
                    <span>Scheduled with backoff and jitter</span>
                    <span className="mono muted">in {formatDuration(Math.max(0, event.nextAttemptAt - now))}</span>
                  </li>
                )}
              </ol>
            </>
          )}

          <h3>Event, as Syncline stored it</h3>
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>

          <h3>Task sent to the task tool</h3>
          {event.task ? (
            <pre>{JSON.stringify(event.task, null, 2)}</pre>
          ) : (
            <p className="muted">No task: {event.lastError ?? "this event type isn't synced."}</p>
          )}
        </div>
      </aside>
    </>
  );
}
