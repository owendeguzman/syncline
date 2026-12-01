import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { EventRecord, HubSnapshot } from "../../worker/lib/types";

/**
 * A live map of the pipeline. Every moving dot is a real event: when a new snapshot arrives we diff it against
 * the previous one and replay what happened to each event (new, retried, rejected, duplicate) as a journey
 * along the edges. Events waiting to retry sit in the retry loop with a countdown ring until their next try.
 */

type Node = "src" | "verify" | "dedupe" | "route" | "deliver" | "task" | "rejected" | "duplicate" | "skipped" | "retry" | "dead";
type Point = { x: number; y: number };
type Layout = { w: number; h: number; vertical: boolean; at: Record<Node, Point> };

const HORIZONTAL: Layout = {
  w: 1000, h: 300, vertical: false,
  at: {
    src: { x: 70, y: 70 }, verify: { x: 242, y: 70 }, dedupe: { x: 414, y: 70 }, route: { x: 586, y: 70 },
    deliver: { x: 758, y: 70 }, task: { x: 930, y: 70 },
    rejected: { x: 242, y: 196 }, duplicate: { x: 414, y: 196 }, skipped: { x: 586, y: 196 },
    retry: { x: 758, y: 196 }, dead: { x: 930, y: 196 },
  },
};

const VERTICAL: Layout = {
  w: 360, h: 548, vertical: true,
  at: {
    src: { x: 95, y: 36 }, verify: { x: 95, y: 128 }, dedupe: { x: 95, y: 220 }, route: { x: 95, y: 312 },
    deliver: { x: 95, y: 404 }, task: { x: 95, y: 512 },
    rejected: { x: 275, y: 128 }, duplicate: { x: 275, y: 220 }, skipped: { x: 275, y: 312 },
    retry: { x: 275, y: 404 }, dead: { x: 275, y: 512 },
  },
};

const MAIN: Node[] = ["src", "verify", "dedupe", "route", "deliver", "task"];
const EDGES: Array<[Node, Node]> = [
  ["src", "verify"], ["verify", "dedupe"], ["dedupe", "route"], ["route", "deliver"], ["deliver", "task"],
  ["verify", "rejected"], ["dedupe", "duplicate"], ["route", "skipped"], ["deliver", "retry"], ["retry", "dead"],
];

const NODE_LABEL: Record<Node, string> = {
  src: "GitHub", verify: "Verify", dedupe: "Dedupe", route: "Route", deliver: "Deliver", task: "Task tool",
  rejected: "Rejected", duplicate: "Duplicate", skipped: "Skipped", retry: "Retry loop", dead: "Dead letter",
};

const DEST_TONE: Partial<Record<Node, Tone>> = { task: "ok", rejected: "bad", dead: "bad", duplicate: "warn", skipped: "muted", retry: "warn" };

type Tone = "flow" | "ok" | "bad" | "warn" | "muted";

interface Particle {
  key: string;
  path: Node[];
  start: number;
  title: string;
}

const SPEED = 0.55; // viewBox units per millisecond
const STAGGER_MS = 140;
const FADE_MS = 350;
const MAX_PARTICLES = 40;

// ---------- Journeys: what happened to an event, as a path through the map ----------

/** Append the outcome of each delivery attempt, starting from attempt index `from`. */
function attemptsPath(event: EventRecord, from: number, path: Node[]): Node[] {
  const attempts = event.history.slice(from);
  attempts.forEach((a, i) => {
    if (i > 0 || path.at(-1) !== "deliver") path.push("deliver");
    if (a.ok) path.push("task");
    else path.push("retry");
  });
  if (event.status === "dead" && path.at(-1) === "retry") path.push("dead");
  return path;
}

function journeyFromStart(event: EventRecord): Node[] {
  if (event.status === "skipped") return ["src", "verify", "dedupe", "route", "skipped"];
  return attemptsPath(event, 0, ["src", "verify", "dedupe", "route", "deliver"]);
}

function journeyFromRetry(event: EventRecord, fromAttempt: number, wasDead: boolean): Node[] {
  return attemptsPath(event, fromAttempt, wasDead ? ["dead", "retry", "deliver"] : ["retry", "deliver"]);
}

// ---------- Geometry ----------

function segmentLengths(layout: Layout, path: Node[]): number[] {
  return path.slice(1).map((n, i) => {
    const a = layout.at[path[i]];
    const b = layout.at[n];
    return Math.hypot(b.x - a.x, b.y - a.y);
  });
}

function positionAt(layout: Layout, p: Particle, now: number): { pt: Point; tone: Tone; opacity: number } | null {
  const lengths = segmentLengths(layout, p.path);
  const total = lengths.reduce((s, l) => s + l, 0);
  const travelled = (now - p.start) * SPEED;
  if (travelled < 0) return null;
  const dest = p.path.at(-1)!;
  const destTone = DEST_TONE[dest] ?? "flow";
  if (travelled >= total) {
    const fade = 1 - (travelled - total) / SPEED / FADE_MS;
    return fade > 0 ? { pt: layout.at[dest], tone: destTone, opacity: fade } : null;
  }
  let left = travelled;
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i]) {
      const a = layout.at[p.path[i]];
      const b = layout.at[p.path[i + 1]];
      const t = lengths[i] === 0 ? 1 : left / lengths[i];
      const lastSegment = i === lengths.length - 1;
      return { pt: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, tone: lastSegment ? destTone : "flow", opacity: 1 };
    }
    left -= lengths[i];
  }
  return null;
}

// ---------- Hooks ----------

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Lay the map out horizontally when its card is wide enough, vertically on narrow screens. */
function useLayout(ref: React.RefObject<HTMLDivElement | null>): Layout {
  const [layout, setLayout] = useState<Layout>(HORIZONTAL);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setLayout(entry.contentRect.width >= 620 ? HORIZONTAL : VERTICAL));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return layout;
}

// ---------- Component ----------

interface Props {
  snapshot: HubSnapshot | null;
  now: number;
  onSelect: (id: string) => void;
}

export function PipelineMap({ snapshot, now, onSelect }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const layout = useLayout(wrap);
  const reduced = usePrefersReducedMotion();

  const particles = useRef<Particle[]>([]);
  const previous = useRef<{ events: Map<string, { attempts: number; status: string }>; duplicates: number; rejected: number } | null>(null);
  const nextSpawn = useRef(0);
  const raf = useRef<number | null>(null);
  const [, redraw] = useReducer((x: number) => x + 1, 0);

  // Diff each new snapshot against the last one and queue a journey per change.
  useEffect(() => {
    if (!snapshot) return;
    const clock = performance.now();
    let spawnAt = Math.max(clock, nextSpawn.current);
    const queue = (path: Node[], title: string, key: string) => {
      if (reduced || particles.current.length >= MAX_PARTICLES) return;
      particles.current.push({ key: `${key}-${spawnAt}`, path, start: spawnAt, title });
      spawnAt += STAGGER_MS;
    };

    const prev = previous.current;
    const oldestFirst = [...snapshot.events].reverse();
    if (!prev) {
      // First load: replay the ten most recent events so the map shows how things flow straight away.
      for (const e of oldestFirst.slice(-10)) queue(journeyFromStart(e), e.payload.data.title, e.id);
    } else {
      for (const e of oldestFirst) {
        const before = prev.events.get(e.id);
        if (!before) queue(journeyFromStart(e), e.payload.data.title, e.id);
        else if (e.history.length > before.attempts) {
          queue(journeyFromRetry(e, before.attempts, before.status === "dead"), e.payload.data.title, e.id);
        }
      }
      const dup = Math.min(5, snapshot.stats.duplicatesBlocked - prev.duplicates);
      for (let i = 0; i < dup; i++) queue(["src", "verify", "dedupe", "duplicate"], "Duplicate delivery", `dup${i}`);
      const rej = Math.min(5, snapshot.stats.rejected - prev.rejected);
      for (let i = 0; i < rej; i++) queue(["src", "verify", "rejected"], "Forged signature", `rej${i}`);
    }

    nextSpawn.current = spawnAt;
    previous.current = {
      events: new Map(snapshot.events.map((e) => [e.id, { attempts: e.history.length, status: e.status }])),
      duplicates: snapshot.stats.duplicatesBlocked,
      rejected: snapshot.stats.rejected,
    };

    // Run the animation loop only while something is moving.
    if (particles.current.length && raf.current === null) {
      const tick = () => {
        const t = performance.now();
        particles.current = particles.current.filter((p) => positionAt(layout, p, t) !== null || p.start > t);
        redraw();
        raf.current = particles.current.length ? requestAnimationFrame(tick) : null;
      };
      raf.current = requestAnimationFrame(tick);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot]);

  useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);

  const s = snapshot?.stats;
  const waiting = snapshot?.events.filter((e) => e.status === "retrying" && e.nextAttemptAt) ?? [];
  const counts: Partial<Record<Node, number | undefined>> = {
    rejected: s?.rejected, duplicate: s?.duplicatesBlocked, skipped: s?.skipped, retry: s?.retrying, dead: s?.dead, task: s?.delivered,
  };
  const t = performance.now();
  const inFlight = particles.current.filter((p) => p.start <= t).length;
  const nodeW = layout.vertical ? 132 : 124;
  // Leave room under the Retry loop node only when events are waiting there.
  const height = layout.vertical ? layout.h : waiting.length > 8 ? 300 : waiting.length ? 270 : 236;
  const nodeH = 40;

  return (
    <section className="card pipeline-card" aria-labelledby="map-title">
      <div className="panel-head">
        <h2 id="map-title">Where every event goes</h2>
        <p className="map-legend" aria-hidden="true">
          <span><i className="dot-flow" /> moving</span>
          <span><i className="dot-ok" /> task created</span>
          <span><i className="dot-warn" /> retrying</span>
          <span><i className="dot-bad" /> rejected or dead</span>
        </p>
      </div>

      <div ref={wrap} className="map-wrap">
        <svg
          viewBox={`0 0 ${layout.w} ${height}`}
          className={`map ${layout.vertical ? "map-vertical" : ""}`}
          role="img"
          aria-label={`Pipeline. ${s?.received ?? 0} events received, ${s?.delivered ?? 0} tasks created, ${s?.retrying ?? 0} waiting to retry, ${s?.dead ?? 0} dead-lettered, ${s?.skipped ?? 0} skipped by rules, ${s?.duplicatesBlocked ?? 0} duplicates and ${s?.rejected ?? 0} forged requests stopped.`}
        >
          {EDGES.map(([a, b]) => (
            <line key={`${a}-${b}`} className={`edge ${MAIN.includes(b) ? "edge-main" : "edge-side"}`}
              x1={layout.at[a].x} y1={layout.at[a].y} x2={layout.at[b].x} y2={layout.at[b].y} />
          ))}

          {/* Dots are drawn under the nodes, so they disappear into a step while it handles them. */}
          {particles.current.map((p) => {
            const pos = positionAt(layout, p, t);
            if (!pos) return null;
            return (
              <circle key={p.key} className={`dot dot-${pos.tone}`} cx={pos.pt.x} cy={pos.pt.y} r={6} opacity={pos.opacity}>
                <title>{p.title}</title>
              </circle>
            );
          })}
          {(Object.keys(layout.at) as Node[]).map((n) => {
            const { x, y } = layout.at[n];
            const main = MAIN.includes(n);
            const count = counts[n];
            return (
              <g key={n} className={`node ${main ? "node-main" : `node-side node-${n}`}${n === "dead" && count ? " node-alert" : ""}`}>
                <rect x={x - nodeW / 2} y={y - nodeH / 2} width={nodeW} height={nodeH} rx={main ? 2 : 0} />
                <text x={x} y={y + 1} dominantBaseline="middle" textAnchor="middle">
                  {NODE_LABEL[n]}{count !== undefined && !main ? ` ${count}` : ""}
                </text>
                {n === "task" && count !== undefined && (
                  <text className="node-sub" x={x} y={y + nodeH / 2 + 18} textAnchor="middle">{count} created</text>
                )}
                {n === "src" && snapshot?.source.nextPollAt && (
                  <text className="node-sub" x={x} y={y + nodeH / 2 + 18} textAnchor="middle">
                    {nextCheckText(snapshot.source.nextPollAt, now)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Events waiting in the retry loop, each with a ring that empties until its next attempt. */}
          {waiting.slice(0, 12).map((e, i) => {
            // Rows of dots under the Retry loop node.
            const perRow = layout.vertical ? 6 : 8;
            const row = Math.floor(i / perRow);
            const inRow = Math.min(perRow, Math.min(12, waiting.length) - row * perRow);
            const x = layout.at.retry.x + ((i % perRow) - (inRow - 1) / 2) * 26;
            const y = layout.at.retry.y + nodeH / 2 + 18 + row * 26;
            const last = e.history.at(-1)?.at ?? e.receivedAt;
            const total = Math.max(1, (e.nextAttemptAt ?? now) - last);
            const left = Math.min(1, Math.max(0, ((e.nextAttemptAt ?? now) - now) / total));
            const c = 2 * Math.PI * 10;
            return (
              <g key={e.id} className="waiting" transform={`translate(${x} ${y})`} onClick={() => onSelect(e.id)}>
                <title>{`${e.payload.data.title}: next try in ${Math.ceil(((e.nextAttemptAt ?? now) - now) / 1000)} s`}</title>
                <circle className="waiting-hit" r={14} />
                <circle className="waiting-ring" r={10} strokeDasharray={`${c * left} ${c}`} transform="rotate(-90)" />
                <circle className="dot dot-warn" r={5} />
              </g>
            );
          })}

        </svg>
      </div>

      <p className="map-summary">
        <span><strong>{inFlight}</strong> moving</span>
        <span><strong>{waiting.length}</strong> waiting to retry</span>
        <span><strong>{s?.tasksLastHour ?? 0}</strong> tasks in the last hour</span>
        {reduced && <span className="muted">Animation off (reduced motion)</span>}
      </p>
    </section>
  );
}

function nextCheckText(nextPollAt: number, now: number): string {
  const s = Math.ceil((nextPollAt - now) / 1000);
  return s <= 0 ? "checking…" : `next check ${s} s`;
}
