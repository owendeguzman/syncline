# Syncline

A small, complete webhook integration: a CRM sends signed webhooks, and Syncline turns them into tasks in a task tool that fails on purpose. It retries with backoff, never creates a task twice, and parks events it can't deliver in a dead-letter list you can retry from the UI.

**Live demo:** _add your workers.dev URL here after deploying_

I built this because most of my day-to-day work is integrations (HubSpot, Business Central, ClickUp, Teams), and the hard part of an integration is almost never the happy path. It's what happens when the other system is slow, rate-limited, down, or sends the same thing twice. This project makes that visible.

## Try it

1. Send a few webhooks with **Deal won** or **Burst of 10**.
2. Turn the **task tool failure rate** up to 80%. Events start failing with 429s, 5xx errors and timeouts, and you can watch the retries get scheduled.
3. Set it back to 0% and watch the queue drain.
4. Click **Resend latest event**. The duplicate is accepted with a 200 but no second task is created.
5. Click **Forged signature**. The request is rejected with a 401 before anything is stored.
6. Click any event to see the original webhook, the task it mapped to, and every delivery attempt.

## How it works

```mermaid
flowchart LR
    CRM[CRM<br/>simulated] -- "POST /api/webhooks/crm<br/>HMAC-signed" --> W[Worker<br/>verify + validate]
    W -- RPC --> H[(SyncHub<br/>Durable Object + SQLite)]
    H -- "create task<br/>Idempotency-Key = event id" --> T[Task tool API<br/>simulated, flaky]
    H -. "alarm: retry when due" .-> H
    UI[React dashboard] -- "poll /api/state" --> W
```

| Concern | What Syncline does | Where |
| --- | --- | --- |
| **Authenticity** | Every webhook carries `t=<timestamp>,v1=<HMAC-SHA256>`. The signature covers the timestamp, so old requests can't be replayed, and it's compared in constant time. | [`worker/lib/signature.ts`](worker/lib/signature.ts) |
| **Validation** | The body is parsed against the expected shape and unknown fields are dropped. Bad JSON gets a 400 and the wrong shape gets a 422. | [`worker/lib/mapping.ts`](worker/lib/mapping.ts) |
| **Duplicates** | Event ids are unique in storage, so a resent webhook is acknowledged and ignored. | [`worker/hub.ts`](worker/hub.ts) |
| **Exactly one task** | The event id is sent as an idempotency key. If a create succeeds but the response is lost, the retry gets the original task back instead of making a second one. | [`worker/lib/mock-tasks-api.ts`](worker/lib/mock-tasks-api.ts) |
| **Retries** | Exponential backoff with full jitter (2 s, 4 s, 8 s… capped at 30 s). Only 408, 429, 5xx and timeouts are retried, because a 400 won't fix itself. | [`worker/lib/delivery.ts`](worker/lib/delivery.ts) |
| **Dead letters** | After 5 failed attempts the event is parked and shown in red. A human can retry it from the UI, and its history is kept. | [`worker/lib/delivery.ts`](worker/lib/delivery.ts) |
| **Scheduling** | No cron and no polling loop. The Durable Object sets an alarm for the earliest due retry and books the next one when it fires. | [`worker/hub.ts`](worker/hub.ts) |
| **Consistency** | One Durable Object runs requests one at a time, so a webhook and a retry can't race on the same event. | [`worker/hub.ts`](worker/hub.ts) |

The delivery rules are pure functions with no I/O, so the state machine is covered by fast unit tests. The Durable Object stays a thin layer around them.

### Deliberate trade-offs

- **The CRM and the task tool are simulated in-process**, so the demo needs no accounts or API keys. Their latency is simulated too. In a real deployment the mock is replaced by a `fetch` to the real API, and the rest stays the same.
- **The dashboard polls every 1.5 s** instead of using WebSockets. It's simpler and plenty for this, and it pauses when the tab is hidden.
- **Storage is capped at the newest 200 events**, because the demo is public.
- **One shared pipeline.** Everyone who opens the demo sees the same data, which is good enough for a showcase.

## Stack

React 19 and TypeScript on the frontend, Cloudflare Workers with a SQLite-backed Durable Object on the backend, built with Vite. Tested with Vitest, with CI on GitHub Actions. It all runs on Cloudflare's free plan.

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars   # local webhook secret
npm run dev                      # http://localhost:5173
npm run check                    # typecheck, tests and build
```

## Deploy

```bash
npx wrangler login
npx wrangler secret put WEBHOOK_SECRET   # any long random string
npm run deploy
```

## Sending a real webhook

```bash
SECRET=local-dev-secret-change-me
BODY='{"id":"evt_demo_1","type":"deal.won","occurredAt":"2026-12-01T10:00:00Z","data":{"company":"Fjord Freight","contact":"Sara Lind","amountDkk":150000}}'
T=$(date +%s)
SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/.* //')
curl -X POST localhost:5173/api/webhooks/crm -H "x-crm-signature: t=$T,v1=$SIG" -d "$BODY"
```

Send it twice and the second one comes back as `"duplicate"`.

---

Built by [Owen De Guzman](https://www.linkedin.com/in/owen-joshua-de-guzman/).
