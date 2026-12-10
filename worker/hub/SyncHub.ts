import { DurableObject } from "cloudflare:workers";
import { nextState } from "../lib/delivery";
import { WATCHED_REPOS } from "../lib/github";
import { buildAttackReport, buildReplayReport } from "../lib/incident-report";
import { createTask } from "../lib/mock-tasks-api";
import { DEFAULT_RULES, route, type Rule } from "../lib/rules";
import type { HubSnapshot, InboundEvent } from "../lib/types";
import { EventStore } from "./event-store";
import { fetchNewEvents, POLL_EVERY_MS } from "./github-poller";
import { IncidentStore } from "./incident-store";
import { createSchema } from "./schema";
import { Settings } from "./settings";
import { computeStats } from "./stats";

/** Only poll GitHub while someone has had the dashboard open recently. No viewers, no API calls. */
const VIEWER_WINDOW_MS = 3 * 60_000;
/** GitHub's search index lags a little, so each poll re-reads the last 2 minutes of the previous window. */
const POLL_OVERLAP_MS = 2 * 60_000;
/** The very first poll (or after a reset) fills the dashboard with the last 2 hours. */
const FIRST_POLL_LOOKBACK_MS = 2 * 60 * 60_000;
/** Chaos scenarios: how long the fault lasts, and how many recent tasks are re-synced through it. */
const FAULT_MS = 20_000;
const REPLAY_EVENTS = 12;
/** The default rules' own skip reasons stay; anything else came from a visitor's rule. */
const DEFAULT_SKIP_REASONS = DEFAULT_RULES.flatMap((r) => (r.then.action === "skip" ? [r.then.reason] : []));
const RESET_SKIP_REASON = "Skipped by a visitor's rule that has since been reset.";

export type IngestResult = "accepted" | "duplicate" | "skipped";

/**
 * The whole pipeline lives in one Durable Object.
 *
 * Why one object: Cloudflare runs a Durable Object's requests one at a time, so a webhook, a retry and a
 * poll can never interleave on the same event. That removes a whole class of race conditions without locks.
 * One object is also plenty for one demo's traffic; a real product would shard by customer or source.
 *
 * Why one alarm for everything: a Durable Object has a single alarm. It's always set to whichever comes
 * first (the next retry, the next poll, or the end of a scenario's fault), and re-booked every time it fires.
 * No cron, no busy loop.
 *
 * The public methods are called by the Worker over RPC. Everything below them is private.
 */
export class SyncHub extends DurableObject<Env> {
  private events: EventStore;
  private incidents: IncidentStore;
  private settings: Settings;
  /** Guards against two polls overlapping (an alarm and a "Check now" click). */
  private polling = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    createSchema(ctx.storage.sql);
    this.events = new EventStore(ctx.storage.sql);
    this.incidents = new IncidentStore(ctx.storage.sql);
    this.settings = new Settings(ctx.storage.sql);
  }

  // =====================================================================
  // Called by the Worker
  // =====================================================================

  /** An event from a verified webhook. */
  async ingest(event: InboundEvent): Promise<{ result: IngestResult }> {
    // Webhook duplicates are counted (a resend is worth showing); poll overlaps aren't (they're expected).
    const result = this.store(event, { countDuplicate: true });
    await this.scheduleAlarm();
    return { result };
  }

  /** Everything the dashboard shows. Also tells the hub someone is watching, which keeps the poller running. */
  async snapshot(): Promise<HubSnapshot> {
    const now = Date.now();
    await this.noteViewer(now);
    this.advanceIncident(now);

    const { stats, health } = computeStats(this.ctx.storage.sql, this.events, this.settings, now);
    return {
      health,
      stats,
      failureRate: this.settings.failureRate,
      source: {
        repos: WATCHED_REPOS,
        lastPollAt: this.settings.lastPollAt,
        nextPollAt: this.settings.nextPollAt,
        lastResult: this.settings.lastPollResult,
        ok: this.settings.pollOk,
        rateLimitRemaining: this.settings.rateLimitRemaining,
      },
      rules: this.settings.rules,
      incidents: this.incidents.list(),
      events: this.events.latest(50),
      serverTime: now,
    };
  }

  /** "Check now" in the UI. Ignored if GitHub was checked in the last 10 seconds. */
  async pollNow(): Promise<{ result: string }> {
    if (Date.now() - (this.settings.lastPollAt ?? 0) < 10_000) return { result: "Checked a moment ago" };
    await this.poll();
    await this.scheduleAlarm();
    return { result: this.settings.lastPollResult ?? "Done" };
  }

  /** Retry a dead-lettered event by hand. It gets a fresh set of attempts; its history is kept. */
  async retry(id: string): Promise<boolean> {
    if (this.events.status(id) !== "dead") return false;
    this.events.requeue(id);
    this.deliver(id);
    await this.scheduleAlarm();
    return true;
  }

  async noteRejected(): Promise<void> {
    this.settings.countRejected();
  }

  async setFailureRate(rate: number): Promise<void> {
    this.settings.failureRate = rate;
  }

  async setRules(rules: Rule[]): Promise<void> {
    this.settings.rules = rules;
  }

  async resetRules(): Promise<void> {
    this.settings.resetRules();
    this.events.replaceSkipReasons(DEFAULT_SKIP_REASONS, RESET_SKIP_REASON);
  }

  /** Clear the demo and start over with a fresh 2-hour look-back. The failure rate and rules are kept. */
  async reset(): Promise<void> {
    this.events.clear();
    this.incidents.clear();
    this.settings.resetKeepingChoices();
    this.settings.lastViewedAt = Date.now();
    this.settings.nextPollAt = Date.now();
    await this.scheduleAlarm();
  }

  // =====================================================================
  // Chaos scenarios
  // =====================================================================

  /**
   * Break the task tool for 20 seconds and re-sync the most recent tasks through it.
   *
   * Why a re-sync: after an outage you replay recent events to be sure nothing was missed. It's a real
   * operation, and it's the hardest test for idempotency: every one of these events already has a task,
   * so a correct pipeline must end with exactly the task ids it started with.
   */
  async startScenario(kind: "outage" | "ratelimit"): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.incidents.open()) return { ok: false, error: "A scenario is already running." };
    const picked = this.events.recentlyDelivered(REPLAY_EVENTS);
    if (picked.length < 3) return { ok: false, error: "Wait until a few tasks have been delivered, then try again." };

    const originalTasks = Object.fromEntries(picked.map((e) => [e.id, e.taskId]));
    this.incidents.startReplay(kind, Date.now(), FAULT_MS, originalTasks);
    for (const { id } of picked) {
      this.events.requeue(id);
      this.deliver(id);
    }
    await this.scheduleAlarm();
    return { ok: true };
  }

  /** The webhook attack runs in the Worker (it needs the webhook handler). This files its report. */
  async recordAttack(result: { startedAt: number; rejected: number; duplicates: number; stored: number }): Promise<void> {
    const now = Date.now();
    this.incidents.recordResolved("attack", result.startedAt, buildAttackReport(result, now), now);
  }

  /** Move a running scenario along: end the fault when its time is up, write the report once all events settled. */
  private advanceIncident(now: number): void {
    const open = this.incidents.open();
    if (!open) return;

    if (!open.faultEnded) {
      if (now < open.faultUntil) return;
      this.incidents.markFaultEnded(open.id);
    }

    const outcomes = this.events.outcomes(open.affected);
    const stillGoing = outcomes.some((e) => e.status === "pending" || e.status === "retrying");
    if (stillGoing) return;

    const attempts = this.events.attemptsSince(open.affected, open.startedAt);
    this.incidents.resolve(open.id, buildReplayReport(open, outcomes, attempts, now), now);
  }

  // =====================================================================
  // The pipeline: store → route → deliver → retry
  // =====================================================================

  private store(event: InboundEvent, opts: { countDuplicate: boolean }): IngestResult {
    if (this.events.exists(event.id)) {
      if (opts.countDuplicate) this.settings.countDuplicate();
      return "duplicate";
    }

    const routing = route(event, this.settings.rules);
    const task = "task" in routing ? routing.task : null;
    this.events.insert(event, { task, skipReason: "skip" in routing ? routing.skip : null }, Date.now());

    if (!task) return "skipped";
    this.deliver(event.id);
    return "accepted";
  }

  /** One delivery attempt. Whatever happens is recorded, and the state machine decides what's next. */
  private deliver(id: string): void {
    const input = this.events.deliveryInput(id);
    if (!input) return;
    const now = Date.now();

    // The event id is the idempotency key, so a retry can never create a second task.
    const response = createTask(
      this.events.taskStore(), input.task, id, this.settings.failureRate, now, Math.random, this.incidents.activeFault(now),
    );
    const ok = response.statusCode >= 200 && response.statusCode < 300;

    this.events.recordAttempt(
      id,
      {
        at: now,
        ok,
        statusCode: response.statusCode,
        error: response.error,
        // The task tool runs in-process, so latency is simulated. A timeout counts as the full 5 seconds.
        durationMs: response.statusCode === 0 ? 5_000 : 80 + Math.round(Math.random() * 320),
        taskId: response.taskId,
      },
      nextState(input.attempts, { ok, statusCode: response.statusCode }, now),
    );
  }

  // =====================================================================
  // The alarm
  // =====================================================================

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const id of this.events.dueForRetry(now)) this.deliver(id);
    this.advanceIncident(now);
    if (this.hasViewer(now) && (this.settings.nextPollAt ?? 0) <= now) await this.poll();
    await this.scheduleAlarm();
  }

  /** Set the alarm for the earliest thing that needs doing, or clear it if nothing does. */
  private async scheduleAlarm(): Promise<void> {
    const candidates: Array<number | null> = [this.events.nextRetryAt()];
    if (this.hasViewer(Date.now())) candidates.push(this.settings.nextPollAt ?? Date.now());
    const open = this.incidents.open();
    if (open && !open.faultEnded) candidates.push(open.faultUntil);

    const times = candidates.filter((t): t is number => t !== null);
    if (times.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...times));
  }

  // =====================================================================
  // GitHub polling
  // =====================================================================

  private hasViewer(now: number): boolean {
    return now - this.settings.lastViewedAt < VIEWER_WINDOW_MS;
  }

  /**
   * Remember that someone is looking. If nobody was (for 3 minutes or more), this is a new visit:
   * restart polling, and put the demo controls back to their defaults.
   *
   * Why restore defaults: the public demo has no login, so anyone can set the failure rate to 100% or
   * publish a rule that skips everything. Without this, the next visitor would find
   * a demo that looks broken. People actively playing keep their changes; a new visit starts clean.
   */
  private async noteViewer(now: number): Promise<void> {
    const wasWatched = this.hasViewer(now);
    this.settings.lastViewedAt = now;
    if (wasWatched) return;

    if (!this.incidents.open()) {
      this.settings.restoreDemoDefaults();
      this.events.replaceSkipReasons(DEFAULT_SKIP_REASONS, RESET_SKIP_REASON);
    }
    if ((this.settings.nextPollAt ?? 0) < now) this.settings.nextPollAt = now;
    await this.scheduleAlarm();
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const now = Date.now();
      const cursor = this.settings.pollCursor;
      const since = new Date(cursor ? Date.parse(cursor) - POLL_OVERLAP_MS : now - FIRST_POLL_LOOKBACK_MS);
      const outcome = await fetchNewEvents(since, this.env.GITHUB_TOKEN, now);

      if (!outcome.ok) {
        this.settings.recordPoll({ at: now, ok: false, message: outcome.message, rateLimitRemaining: outcome.rateLimitRemaining });
        this.settings.nextPollAt = outcome.retryAt;
        return;
      }

      let fresh = 0;
      let alreadySeen = 0;
      for (const event of outcome.events) {
        if (this.store(event, { countDuplicate: false }) === "duplicate") alreadySeen++;
        else fresh++;
      }
      const newest = outcome.events.at(-1)?.occurredAt;
      if (newest && (!cursor || newest > cursor)) this.settings.pollCursor = newest;

      const message = fresh === 0 ? "Nothing new" : `${fresh} new${alreadySeen ? `, ${alreadySeen} already seen` : ""}`;
      this.settings.recordPoll({ at: now, ok: true, message, rateLimitRemaining: outcome.rateLimitRemaining });
      this.settings.nextPollAt = now + POLL_EVERY_MS;
    } finally {
      this.polling = false;
    }
  }
}
