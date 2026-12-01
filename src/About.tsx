const CONCERNS: Array<[string, string]> = [
  ["Real source", "Every minute Syncline asks GitHub's search API for new issues and pull requests in 12 public repos, with one request for all of them. It only polls while someone has the dashboard open."],
  ["Routing rules", "Issues become triage tasks, and bug or regression labels make them urgent. Ready pull requests become review tasks. Drafts and bot PRs are skipped, and the reason is stored with the event."],
  ["Signed webhooks", "The webhook endpoint takes real GitHub deliveries, verified with X-Hub-Signature-256 (HMAC-SHA256 of the body), compared in constant time. Forged requests never reach storage."],
  ["One id, two ways in", "An issue can arrive by polling or by webhook. Both map to the same id, so it's synced once whichever comes first. Overlapping poll windows are absorbed the same way."],
  ["Exactly one task", "The event id is sent to the task tool as an idempotency key. If a create succeeded but the response was lost, the retry gets the original task back."],
  ["Retries", "Exponential backoff with full jitter: up to 2 s, 4 s, 8 s and so on, capped at 30 s. Only 408, 429, 5xx and timeouts are retried, because a 400 won't fix itself."],
  ["Dead letters", "After 5 failed attempts the event is parked and shown in red. A person can retry it, and its history is kept."],
  ["Pipeline map", "Every dot on the dashboard's map is a real event. Each refresh is compared with the last one, and what happened to each event is replayed along the edges: rejected, caught as a duplicate, skipped, retried or delivered."],
  ["Rate limits", "GitHub's remaining quota is read on every poll. On a 403 or 429 the poller waits until the reset time GitHub gives instead of hammering the API."],
];

export function About() {
  return (
    <article className="about">
      <header className="page-head">
        <div>
          <h1>How it works</h1>
          <p className="lede">
            Live GitHub activity is turned into tasks in a task tool that fails on purpose. The hard part of an
            integration is rarely the happy path. It's what happens when the other system is slow, rate-limited, down,
            or sends the same thing twice.
          </p>
        </div>
      </header>

      <section className="card flow" aria-label="Request flow">
        <ol>
          <li><strong>GitHub</strong><span>polled every minute, or sends a signed webhook</span></li>
          <li><strong>Worker</strong><span>verifies signatures and validates the data</span></li>
          <li><strong>SyncHub</strong><span>stores the event in SQLite and applies the routing rules</span></li>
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
          <li>The GitHub data is real. The task tool is simulated in-process so you can control how flaky it is. In production it becomes a <code>fetch</code> to ClickUp, Jira or Asana and nothing else changes.</li>
          <li>GitHub only sends webhooks for repos you own, so the public repos are polled. The webhook endpoint is ready for a repo you do own.</li>
          <li>The dashboard polls every 1.5 seconds instead of holding a WebSocket open. It's simpler, and it pauses when the tab is hidden.</li>
          <li>Storage keeps the newest 200 events, because the demo is public.</li>
        </ul>
        <h2>Stack</h2>
        <p>React 19 and TypeScript, Cloudflare Workers and a SQLite-backed Durable Object, Vite, Vitest and GitHub Actions. It runs on the free plan.</p>
      </section>
    </article>
  );
}
