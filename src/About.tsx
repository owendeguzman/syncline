const CONCERNS: Array<[string, string]> = [
  ["Authenticity", "Every webhook is signed with HMAC-SHA256 over a timestamp and the body. Old signatures are rejected, so a captured request can't be replayed, and the comparison runs in constant time."],
  ["Validation", "Bodies are checked against the expected shape and unknown fields are dropped. Bad JSON gets a 400 and the wrong shape gets a 422."],
  ["Duplicates", "Event ids are unique in storage. A resent webhook is answered with a 200 and otherwise ignored, so the sender stops retrying."],
  ["Exactly one task", "The event id is sent to the task tool as an idempotency key. If a create succeeded but the response was lost, the retry gets the original task back."],
  ["Retries", "Exponential backoff with full jitter: up to 2 s, 4 s, 8 s and so on, capped at 30 s. Only 408, 429, 5xx and timeouts are retried. A 400 won't fix itself."],
  ["Dead letters", "After 5 failed attempts the event is parked and shown in red. A person can retry it, and its history is kept."],
  ["Scheduling", "No cron and no polling loop. The Durable Object sets an alarm for the earliest due retry and books the next one when it fires."],
  ["Consistency", "One Durable Object handles one request at a time, so a webhook and a retry can never race on the same event."],
];

export function About() {
  return (
    <article className="about">
      <header className="page-head">
        <div>
          <h1>How it works</h1>
          <p className="lede">
            The hard part of an integration is rarely the happy path. It's what happens when the other system is slow,
            rate-limited, down, or sends the same thing twice.
          </p>
        </div>
      </header>

      <section className="card flow" aria-label="Request flow">
        <ol>
          <li><strong>CRM</strong><span>sends a signed webhook</span></li>
          <li><strong>Worker</strong><span>verifies the signature and validates the body</span></li>
          <li><strong>SyncHub</strong><span>stores the event in SQLite and maps it to a task</span></li>
          <li><strong>Task tool</strong><span>creates the task, or fails and gets retried</span></li>
        </ol>
      </section>

      <section className="concerns" aria-label="What Syncline handles">
        {CONCERNS.map(([title, body]) => (
          <div key={title} className="card concern">
            <h2>{title}</h2>
            <p>{body}</p>
          </div>
        ))}
      </section>

      <section className="card prose">
        <h2>Deliberate trade-offs</h2>
        <ul>
          <li>The CRM and the task tool are simulated in-process, so the demo needs no accounts. In production the mock becomes a <code>fetch</code> to the real API and nothing else changes.</li>
          <li>The dashboard polls every 1.5 seconds instead of holding a WebSocket open. It's simpler, and it pauses when the tab is hidden.</li>
          <li>Storage keeps the newest 200 events, because the demo is public.</li>
        </ul>
        <h2>Stack</h2>
        <p>React 19 and TypeScript, Cloudflare Workers and a SQLite-backed Durable Object, Vite, Vitest and GitHub Actions. It runs on the free plan.</p>
      </section>
    </article>
  );
}
