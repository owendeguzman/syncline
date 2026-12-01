import { useState } from "react";
import type { SourceStatus } from "../../worker/lib/types";
import type { SimulateKind } from "../lib/api";
import { formatAgo } from "../lib/format";
import type { Message } from "../lib/useActions";

/**
 * The left column of the pipeline page: where the data comes from (GitHub), and the controls for
 * breaking things on purpose. Results of each action show in the line at the bottom.
 */

interface ControlPanelProps {
  busy: boolean;
  hasEvents: boolean;
  hasSelection: boolean;
  failureRate: number;
  source: SourceStatus | undefined;
  now: number;
  message: Message | null;
  onPoll: () => void;
  onSimulate: (kind: SimulateKind) => void;
  onFailureRate: (rate: number) => void;
  onReset: () => void;
}

export function ControlPanel(props: ControlPanelProps) {
  const { busy, hasEvents, hasSelection, failureRate, source, now, message, onPoll, onSimulate, onFailureRate, onReset } = props;
  // While dragging, show the local value. Only send it to the server when the user lets go.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? failureRate;
  const commit = () => {
    if (draft === null) return;
    onFailureRate(draft);
    setDraft(null);
  };

  const nextIn = source?.nextPollAt ? Math.max(0, Math.ceil((source.nextPollAt - now) / 1000)) : null;

  return (
    <section className="card controls" aria-labelledby="source-title">
      <h2 id="source-title">Live source</h2>
      <div className="source">
        <p className="source-name">
          <span className={`dot ${source && !source.ok ? "dot-bad" : "dot-live"}`} aria-hidden="true" />
          New issues and PRs on GitHub
        </p>
        <details>
          <summary>{source?.repos.length ?? "–"} public repos</summary>
          <ul className="repo-list">
            {source?.repos.map((r) => (
              <li key={r}><a href={`https://github.com/${r}`} target="_blank" rel="noreferrer">{r}</a></li>
            ))}
          </ul>
        </details>
        <p className={`source-status${source && !source.ok ? " source-error" : ""}`} aria-live="polite">
          {!source || source.lastPollAt === null
            ? "Checking GitHub…"
            : <>Checked {formatAgo(source.lastPollAt, now)} · {source.lastResult}</>}
        </p>
        <div className="source-row">
          <button className="secondary" onClick={onPoll} disabled={busy}>Check now</button>
          <span className="hint">{nextIn === null ? "" : nextIn === 0 ? "Checking…" : `Next check in ${nextIn} s`}</span>
        </div>
      </div>

      <h2>Break things</h2>
      <div className="button-row">
        <button className="secondary" onClick={() => onSimulate("duplicate")} disabled={busy || !hasEvents}>
          Resend {hasSelection ? "selected" : "latest"} as webhook
        </button>
        <button className="secondary" onClick={() => onSimulate("bad-signature")} disabled={busy || !hasEvents}>Forged signature</button>
      </div>

      <div className="slider">
        <label htmlFor="failure-rate">
          Task tool failure rate <output htmlFor="failure-rate">{Math.round(shown * 100)}%</output>
        </label>
        <input
          id="failure-rate"
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(shown * 100)}
          onChange={(e) => setDraft(Number(e.target.value) / 100)}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <p className="hint">Failures are 429s, 500s, 503s and timeouts. Try 80%, click Check now, then set it back to 0% and watch the queue drain.</p>
      </div>

      <p className={`result${message ? ` result-${message.tone}` : ""}`} role="status" aria-live="polite">
        {message?.text ?? "Webhook responses show up here."}
      </p>

      <button className="link" onClick={onReset} disabled={busy}>Clear and start over</button>
    </section>
  );
}
