# Syncline

Real, live GitHub activity turned into tasks. Syncline watches 12 popular open-source repos for new issues and pull requests and routes them into a task tool. The task tool fails on purpose, so you can watch the retries, de-duplication and dead-lettering happen.

**Live demo:** _add your workers.dev URL here after deploying_

I built this because most of my day-to-day work is integrations (HubSpot, Business Central, ClickUp, Teams), and the hard part of an integration is almost never the happy path. It's what happens when the other system is slow, rate-limited, down, or sends the same thing twice. This project makes that visible, using real data.

## Try it

1. Open the dashboard. Within a few seconds Syncline pulls the last two hours of new issues and PRs from repos like `microsoft/vscode`, `vercel/next.js` and `facebook/react`.
2. Look at the routing: issues become triage tasks, and bug labels make them urgent. Ready PRs become review tasks. Draft and bot PRs are skipped with the reason shown.
3. Turn the **task tool failure rate** up to 80% and click **Check now**. Deliveries start failing with 429s, 5xx errors and timeouts, and the retries get scheduled.
4. Set it back to 0% and watch the queue drain.
5. Click **Resend latest as webhook**. The event comes back as a signed GitHub webhook and is recognised as a duplicate, so no second task is created.
6. Click **Forged signature**. The webhook is rejected with a 401 before anything is stored.
7. Click any row to see the original GitHub data, the task it became and every delivery attempt.

## Three things worth a look

1. **The pipeline map** on the dashboard: every dot is a real event, replayed through the stages.
2. **The rule editor with dry run** (Rules page): change the routing rules and see exactly which of the last 50 real events would be handled differently, before you publish.
3. **Chaos scenarios with incident reports** (Chaos page): break the task tool on purpose and get a report showing how it recovered, with 0 duplicate tasks and 0 lost.

### The pipeline map

The dashboard draws the pipeline (GitHub → Verify → Dedupe → Route → Deliver → Task tool) and every dot on it is a real event. Each time the dashboard refreshes, it compares the new state with the previous one and replays what happened to each event along the edges:

- Forged requests stop at **Rejected** and resends are caught at **Duplicate**.
- Drafts and bot PRs turn off at **Skipped**.
- Failed deliveries drop into the **Retry loop** and wait there with a ring that empties until their next try. When they run out of tries they move to **Dead letter**.

It lays out horizontally on wide screens and vertically on phones (it measures its own width with `ResizeObserver`). The animation loop only runs while something is moving, and with reduced motion turned on it shows the counts without animating. Source: [`src/components/PipelineMap.tsx`](src/components/PipelineMap.tsx).

### The rule editor

Routing rules are data stored in the Durable Object, not code. Each rule has a WHEN (type, author, draft state, label keywords, title keywords, repos) and a THEN (create a task with a priority and due date, or skip with a reason). They run top to bottom and the first match decides.

The editor keeps your changes as a draft. On every edit, the draft runs against the last 50 real events, **in the browser, with the same rule engine module the server uses** ([`worker/lib/rules.ts`](worker/lib/rules.ts)), so the preview can't drift from production. You see how many events each rule decides, and every event whose outcome would change (task → skipped, new priority, and so on) before you publish. Published rules are validated again on the server, and conditions are keyword lists rather than regular expressions, so nobody can publish a regex that hangs the Worker.

### Chaos scenarios and incident reports

| Scenario | What happens | What the report proves |
| --- | --- | --- |
| **Task tool outage** | 20 s of 503s while the 12 most recent tasks are re-synced through it | Backoff recovers on its own, and every event keeps its original task ID |
| **Rate-limit storm** | 20 s of 429s, same re-sync | Jittered retries spread out instead of hammering the API |
| **Webhook attack** | 10 webhooks with guessed secrets, then 10 correctly signed replays | Forged requests never reach storage, and replays create no tasks |

Re-syncing after an outage is a real operation. The report compares each event's task ID before and after: a correct pipeline ends with the same IDs it started with. The idempotency key makes that possible, and the report checks it rather than assuming it. Each report has the impact (affected, failed attempts, time to recover after the fault, duplicate tasks, lost, dead-lettered) and a timeline. The fault is injected before the task tool's idempotency check, because a server that's down can't look anything up.

## How it works

```mermaid
flowchart LR
    GH[GitHub search API<br/>12 public repos] -- "poll every 60 s<br/>while someone is watching" --> H
    WH[GitHub webhook<br/>X-Hub-Signature-256] -- "POST /api/webhooks/github" --> W[Worker<br/>verify + validate]
    W -- RPC --> H[(SyncHub<br/>Durable Object + SQLite)]
    H -- "create task<br/>Idempotency-Key = event id" --> T[Task tool API<br/>simulated, flaky]
    H -. "one alarm: next retry or next poll" .-> H
    UI[React dashboard] -- "GET /api/state" --> W
```

| Concern | What Syncline does | Where |
| --- | --- | --- |
| **Real source** | One GitHub search request covers all 12 repos. It runs every 60 s, and only while someone has had the dashboard open in the last 3 minutes, so an idle demo makes no API calls. | [`worker/hub/SyncHub.ts`](worker/hub/SyncHub.ts), [`worker/lib/github.ts`](worker/lib/github.ts) |
| **Routing rules** | Issues → triage tasks, urgent if labelled bug, regression, crash or security. Ready PRs → review tasks. Drafts and bot PRs are skipped, with the reason stored. | [`worker/lib/mapping.ts`](worker/lib/mapping.ts) |
| **Authenticity** | The webhook endpoint takes real GitHub deliveries, signed with `X-Hub-Signature-256` (HMAC-SHA256 of the raw body). The comparison runs in constant time, and the tests check against GitHub's own published example. | [`worker/lib/signature.ts`](worker/lib/signature.ts) |
| **Untrusted input** | Payloads are parsed field by field, strings are length-capped, and only `https://github.com/` links are kept. | [`worker/lib/github.ts`](worker/lib/github.ts) |
| **Duplicates** | Polled items and webhooks map to the same id (`gh_<GitHub id>`). Whichever arrives first wins, and overlapping poll windows are absorbed. | [`worker/hub/SyncHub.ts`](worker/hub/SyncHub.ts) |
| **Exactly one task** | The event id is sent as an idempotency key. If a create succeeds but the response is lost, the retry gets the original task back. | [`worker/lib/mock-tasks-api.ts`](worker/lib/mock-tasks-api.ts) |
| **Retries** | Exponential backoff with full jitter (2 s, 4 s, 8 s… capped at 30 s, up to 8 attempts). Only 408, 429, 5xx and timeouts are retried. | [`worker/lib/delivery.ts`](worker/lib/delivery.ts) |
| **Dead letters** | After 8 failed attempts the event is parked and shown in red. A person can retry it from the UI, and its history is kept. | [`worker/lib/delivery.ts`](worker/lib/delivery.ts) |
| **Rate limits** | GitHub's remaining quota is read on every poll. On a 403 or 429 the poller waits until GitHub's reset time. | [`worker/hub/SyncHub.ts`](worker/hub/SyncHub.ts) |
| **Scheduling** | No cron. One Durable Object alarm wakes the pipeline for whichever comes first, the next retry or the next poll. | [`worker/hub/SyncHub.ts`](worker/hub/SyncHub.ts) |

The rules (routing, retry decisions, signature checks, GitHub parsing) are pure functions without I/O, covered by fast unit tests. The Durable Object is a thin layer around them.

### Deliberate trade-offs

- **The GitHub data is real; the task tool is simulated** in-process, so anyone can control how flaky it is. In production it becomes a `fetch` to ClickUp, Jira or Asana, and nothing else changes. Its latency is simulated too.
- **Polling the public repos**, because GitHub only sends webhooks for repos you own. The webhook endpoint is ready for one you do own (see below).
- **The dashboard polls every 1.5 s** instead of using WebSockets. It's simpler, and it pauses when the tab is hidden.
- **Storage is capped at the newest 200 events**, because the demo is public.

## Code map

```
worker/
  index.ts              HTTP routes only
  webhook.ts            POST /api/webhooks/github: size → signature → parse → store
  demo.ts               the demo buttons that act as GitHub (resend, forged signature, attack)
  hub/
    SyncHub.ts          the Durable Object: store → route → deliver → retry, plus the alarm
    event-store.ts      every query about events, attempts and tasks
    incident-store.ts   every query about chaos incidents
    settings.ts         typed stored settings and counters
    stats.ts            the dashboard numbers
    github-poller.ts    one GitHub search request
    schema.ts           the SQLite tables, column by column
  lib/                  pure logic with unit tests: rules, delivery, signature, github, incident-report, kpis
src/
  App.tsx               the shell: navigation, current page, drawer, toast
  pages/                one file per page
  components/           one component per file
  lib/                  API client, formatting, and the hooks for data, routing and actions
```

The reasoning behind the structure and the main choices is in [docs/DECISIONS.md](docs/DECISIONS.md).

## Stack

React 19 and TypeScript on the frontend, Cloudflare Workers with a SQLite-backed Durable Object on the backend, built with Vite. Tested with Vitest, with CI on GitHub Actions. It all runs on Cloudflare's free plan.

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars   # webhook secret, and an optional GitHub token
npm run dev
npm run check                    # typecheck, tests and build
```

No GitHub token is needed locally: unauthenticated search allows 10 requests a minute and Syncline uses 1.

## Deploy

```bash
npx wrangler login
npx wrangler secret put WEBHOOK_SECRET   # any long random string
npx wrangler secret put GITHUB_TOKEN     # recommended: a fine-grained token with no permissions
npm run deploy
```

Cloudflare's outbound IPs are shared, so the anonymous GitHub limit can run out because of other people's traffic. A token with no permissions at all (public data only) gives Syncline its own quota.

## Connect a real repo's webhook

In a repo you own: **Settings → Webhooks → Add webhook**

- Payload URL: `https://<your-worker>.workers.dev/api/webhooks/github`
- Content type: `application/json`
- Secret: the same `WEBHOOK_SECRET`
- Events: **Issues** and **Pull requests**

Open an issue and it shows up as a task within a second, marked *via webhook*.

Or send one by hand:

```bash
SECRET=local-dev-secret-change-me
BODY='{"action":"opened","issue":{"id":999000111,"number":7,"title":"Webhook test","html_url":"https://github.com/you/repo/issues/7","created_at":"2026-12-01T15:20:00Z","user":{"login":"you","type":"User"},"labels":[{"name":"bug"}]},"repository":{"full_name":"you/repo"}}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/.* //')"
curl -X POST localhost:5173/api/webhooks/github -H "x-github-event: issues" -H "x-hub-signature-256: $SIG" -d "$BODY"
```

Send it twice and the second one comes back as `"duplicate"`.

---

Built by [Owen De Guzman](https://www.linkedin.com/in/owen-joshua-de-guzman/).
