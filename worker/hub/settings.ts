import { DEFAULT_RULES, type Rule } from "../lib/rules";

/**
 * Typed access to the `meta` key/value table.
 *
 * Why a class instead of getMeta("some_key") calls: string keys spread across a file are easy to mistype
 * and impossible to find. Here every stored setting has one name, one type and one default.
 */
export class Settings {
  constructor(private sql: SqlStorage) {}

  // ---- raw access ----

  private get(key: string): string | null {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? String(row.value) : null;
  }

  private set(key: string, value: string | number): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key, String(value),
    );
  }

  private num(key: string): number | null {
    const v = this.get(key);
    return v === null ? null : Number(v);
  }

  private increment(key: string): void {
    this.set(key, (this.num(key) ?? 0) + 1);
  }

  // ---- demo controls ----

  get failureRate(): number {
    return this.num("failure_rate") ?? 0.3;
  }
  set failureRate(rate: number) {
    this.set("failure_rate", Math.min(1, Math.max(0, rate)));
  }

  get rules(): Rule[] {
    const stored = this.get("rules");
    return stored ? (JSON.parse(stored) as Rule[]) : DEFAULT_RULES;
  }
  set rules(rules: Rule[]) {
    this.set("rules", JSON.stringify(rules));
  }
  resetRules(): void {
    this.sql.exec("DELETE FROM meta WHERE key = 'rules'");
  }

  // ---- counters shown on the dashboard ----

  get duplicatesBlocked(): number { return this.num("duplicates_blocked") ?? 0; }
  countDuplicate(): void { this.increment("duplicates_blocked"); }

  get rejected(): number { return this.num("rejected") ?? 0; }
  countRejected(): void { this.increment("rejected"); }

  // ---- viewer tracking (we only poll GitHub while someone is watching) ----

  get lastViewedAt(): number { return this.num("last_viewed_at") ?? 0; }
  set lastViewedAt(t: number) { this.set("last_viewed_at", t); }

  // ---- GitHub poller state ----

  get pollCursor(): string | null { return this.get("poll_cursor"); }
  set pollCursor(iso: string) { this.set("poll_cursor", iso); }

  get nextPollAt(): number | null { return this.num("next_poll_at"); }
  set nextPollAt(t: number) { this.set("next_poll_at", t); }

  get lastPollAt(): number | null { return this.num("last_poll_at"); }
  get lastPollResult(): string | null { return this.get("last_poll_result"); }
  get pollOk(): boolean { return this.get("poll_ok") !== "0"; }
  get rateLimitRemaining(): number | null { return this.num("rate_remaining"); }

  recordPoll(result: { at: number; ok: boolean; message: string; rateLimitRemaining: number | null }): void {
    this.set("last_poll_at", result.at);
    this.set("poll_ok", result.ok ? "1" : "0");
    this.set("last_poll_result", result.message);
    if (result.rateLimitRemaining !== null) this.set("rate_remaining", result.rateLimitRemaining);
  }

  /** Put back the demo controls a visitor may have changed: the failure rate and the routing rules. */
  restoreDemoDefaults(): void {
    this.sql.exec("DELETE FROM meta WHERE key IN ('failure_rate', 'rules')");
  }

  /** Clear everything except the things a person chose (failure rate and rules). */
  resetKeepingChoices(): void {
    const keep = this.sql.exec("SELECT key, value FROM meta WHERE key IN ('failure_rate', 'rules')").toArray();
    this.sql.exec("DELETE FROM meta");
    for (const row of keep) this.set(String(row.key), String(row.value));
  }
}
