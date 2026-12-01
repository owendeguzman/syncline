import { useState } from "react";
import type { HubSnapshot } from "../../worker/lib/types";
import { formatDuration, formatPercent } from "../lib/format";

// One lead number told as a sentence, with a real per-minute chart under it,
// and the supporting numbers as a ruled list beside it, each with its context.

export function KpiReadout({ snapshot, onReview }: { snapshot: HubSnapshot | null; onReview: () => void }) {
  const s = snapshot?.stats;
  const rate = s?.successRate ?? null;
  const prev = s?.successRatePrevious ?? null;
  const deltaPts = rate !== null && prev !== null ? Math.round((rate - prev) * 100) : null;

  return (
    <section className="readout" aria-label="Key numbers">
      <div className="readout-lead">
        <p className="lead-line">
          <span className="lead-num">{s ? s.tasksLastHour : "–"}</span>
          <span className="lead-text">{s?.tasksLastHour === 1 ? "task" : "tasks"} created in the last hour</span>
        </p>
        <Sparkline values={s?.tasksPerMinute ?? []} serverTime={snapshot?.serverTime ?? Date.now()} />
      </div>

      <dl className="readout-list">
        <div>
          <dt>Delivery success, last 15 min</dt>
          <dd>
            <span className="num">{s ? formatPercent(rate) : "–"}</span>
            <span className={`ctx${deltaPts === null ? "" : deltaPts > 0 ? " up" : deltaPts < 0 ? " down" : ""}`}>
              {deltaPts === null
                ? "nothing earlier to compare"
                : deltaPts === 0
                  ? "same as the 15 min before"
                  : `${deltaPts > 0 ? "up" : "down"} ${Math.abs(deltaPts)} pts on the 15 min before`}
            </span>
          </dd>
        </div>
        <div>
          <dt>Time to task</dt>
          <dd>
            <span className="num">{s?.p50DeliveryMs != null ? formatDuration(s.p50DeliveryMs) : "–"}</span>
            <span className="ctx">{s?.p95DeliveryMs != null ? `typical. 95% within ${formatDuration(s.p95DeliveryMs)}` : "no tasks in the last hour"}</span>
          </dd>
        </div>
        <div className={s?.dead ? "is-alert" : undefined}>
          <dt>Dead-lettered</dt>
          <dd>
            <span className="num">{s ? s.dead : "–"}</span>
            {s?.dead ? (
              <button className="inline-action" onClick={onReview}>Review them</button>
            ) : (
              <span className="ctx">nothing needs a person</span>
            )}
          </dd>
        </div>
      </dl>

      <p className="readout-strip">
        <span>In retry <strong>{s?.retrying ?? "–"}</strong></span>
        <span>Skipped by rules <strong>{s?.skipped ?? "–"}</strong></span>
        <span>Duplicates blocked <strong>{s?.duplicatesBlocked ?? "–"}</strong></span>
        <span>Forged requests stopped <strong>{s?.rejected ?? "–"}</strong></span>
        <span>Received <strong>{s?.received ?? "–"}</strong></span>
      </p>
    </section>
  );
}

const minuteFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Tasks per minute with a baseline and time axis. Past minutes muted, the current minute in the accent. */
function Sparkline({ values, serverTime }: { values: number[]; serverTime: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = values.length || 60;
  const max = Math.max(1, ...values);
  const w = 360;
  const h = 48;
  const slot = w / n;
  const minuteOf = (i: number) => minuteFmt.format(serverTime - (n - 1 - i) * 60_000);

  return (
    <figure className="spark">
      <svg viewBox={`0 0 ${w} ${h + 1}`} preserveAspectRatio="none" role="img"
        aria-label={`Tasks created per minute over the last hour. Busiest minute: ${max}.`}
        onMouseLeave={() => setHover(null)}>
        {values.map((v, i) => {
          const bh = v === 0 ? 0 : Math.max(2, (v / max) * (h - 4));
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect className="spark-hit" x={i * slot} y={0} width={slot} height={h} />
              {bh > 0 && (
                <rect className={`spark-bar${i === n - 1 ? " spark-now" : ""}${hover === i ? " spark-hover" : ""}`}
                  x={i * slot + 0.75} y={h - bh} width={Math.max(1, slot - 1.5)} height={bh} />
              )}
            </g>
          );
        })}
        <line className="spark-base" x1={0} x2={w} y1={h + 0.5} y2={h + 0.5} />
      </svg>
      <figcaption className="spark-axis" aria-live="polite">
        {hover === null ? (
          <>
            <span>{minuteOf(0)}</span>
            <span>peak {max} per minute</span>
            <span>now</span>
          </>
        ) : (
          <span className="spark-read">{minuteOf(hover)}: {values[hover]} {values[hover] === 1 ? "task" : "tasks"}</span>
        )}
      </figcaption>
    </figure>
  );
}
