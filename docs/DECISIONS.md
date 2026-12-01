# Why it's built this way

The decisions behind Syncline, what I considered instead, and what each one costs. The code has short "why" notes at the places these decisions show up; this is the longer version.

## Architecture

### One Durable Object holds the whole pipeline
**Decision:** every event, attempt, task and setting lives in one Cloudflare Durable Object (`worker/hub/SyncHub.ts`) with its built-in SQLite.

**Why:** a Durable Object handles one request at a time. A webhook, a scheduled retry and a GitHub poll can never interleave on the same event, so there are no race conditions to reason about and no locks to write. SQLite inside the object means there's no separate database to set up, and it's all on Cloudflare's free plan.

**Instead I could have used:** Workers + D1 + Queues. That's the "proper" scale-out shape, but it needs three products, and concurrency has to be handled by hand (unique constraints plus careful retries).

**Cost:** one object is one machine. It's fine for a demo. A real product would shard, one object per customer or per source.

### One alarm for retries, polling and scenarios
**Decision:** a Durable Object has a single alarm. `scheduleAlarm()` always sets it to whichever comes first: the next retry, the next GitHub poll, or the end of a chaos scenario's fault.

**Why:** no cron jobs, no `setInterval` that dies with the process, and nothing runs when nothing is due. When the demo is idle, it costs nothing.

### Pure logic in `worker/lib`, storage in `worker/hub`
**Decision:** everything that decides something (routing rules, the retry state machine, signature checks, GitHub parsing, incident reports, KPI maths) is a pure function in `worker/lib`, with no I/O. The `hub` folder only stores and fetches.

**Why:** the rules are the part that must be right, and pure functions can be tested in milliseconds without a database or a network. 47 tests run in about 100 ms. It also means the browser can import the same rule engine for the dry run (see below).

### SQL lives in named store classes
**Decision:** `EventStore`, `IncidentStore` and `Settings` own every query. `SyncHub` calls methods like `events.requeue(id)` and never writes SQL.

**Why:** `SyncHub` should read like a description of the pipeline (store, route, deliver, retry), not like a wall of SQL. A query with a name is also easier to find and change. `Settings` replaced loose `getMeta("some_key")` calls, so every stored value has one name, one type and one default.

## Reliability

### The event id is the idempotency key
**Decision:** each GitHub item becomes the event id `gh_<GitHub id>`, and that same id is sent to the task tool as the idempotency key.

**Why:** it solves two problems with one value. Syncline never stores the same issue twice, whether it arrives by polling, by webhook, or both. And the task tool never creates a second task for it, even when a request succeeded but the response was lost and we retry. The chaos reports check this by comparing task ids before and after, rather than assuming it.

### Exponential backoff with full jitter, 8 attempts, then a dead letter
**Decision:** retry waits are random between 0 and 2 s, 4 s, 8 s… (capped at 30 s). Only 408, 429, 5xx and timeouts are retried. After 8 failures, the event is dead-lettered for a person.

**Why:** jitter spreads retries out, so a recovering API isn't hit by every failed event at once (AWS's write-up on this is the standard reference). A 400 won't fix itself, so retrying it only wastes calls. A dead letter is better than retrying forever: a person sees it, and it doesn't hide in a queue.

**Cost:** a long outage dead-letters events. That's deliberate: the incident report says so, instead of pretending all is well.

### Faults are injected before the idempotency check
**Decision:** in the simulated task tool, an outage or rate-limit storm fails the request before it looks anything up.

**Why:** a server that's down can't check whether a task exists. Doing it the other way round would make the outage test pass for the wrong reason.

### Webhook signatures in GitHub's exact format
**Decision:** `X-Hub-Signature-256: sha256=<HMAC of the raw body>`, compared in constant time. A test checks it against GitHub's own published example.

**Why:** it means a real repository's webhook can point at Syncline. The signature is checked against the raw text before parsing, because re-serialising JSON can change bytes and break a valid signature. Forged requests are rejected before anything touches storage.

## The three features

### Pipeline map: replaying diffs, not streaming events
**Decision:** the browser compares each snapshot with the previous one and animates what changed (new event, new attempt, new duplicate, new rejection).

**Why:** the server stays simple. It doesn't need to know the map exists, and there's no event stream to keep open. Every dot is still a real event. The animation loop only runs while something moves, and with reduced motion turned on the map shows counts without animating.

### Rule editor: the same engine on both sides
**Decision:** `worker/lib/rules.ts` has no dependencies, so the React app imports it directly. The dry run runs the draft rules against the last 50 real events in the browser; publishing sends them to the server, which validates them again and uses the same function.

**Why:** a preview built from a second implementation eventually disagrees with production. Sharing the module makes that impossible.

**Also:** conditions are keyword lists, not regular expressions. The demo is public, and a regular expression from a stranger can hang a server (ReDoS).

### Chaos scenarios re-sync real tasks
**Decision:** an outage scenario breaks the task tool for 20 seconds and re-sends the 12 most recently delivered events through it.

**Why:** re-syncing after an outage is something you'd really do, and it's the hardest test for idempotency, because every one of those events already has a task. "12 of 12 kept their original task id" is evidence, not a claim.

## Frontend

### No router, no state library, no component library
**Decision:** a five-line hash router (`useHashRoute`), state in `App` passed down as props, and plain CSS.

**Why:** five pages, one piece of server data and three bits of UI state. Each library would add more to learn and read than it saves. Every component's inputs are visible in its props.

### Polling every 1.5 seconds instead of WebSockets
**Why:** the data changes every second or two, one small JSON request is cheap, and polling has no connection to manage, drop or reconnect. It pauses while the tab is hidden. The countdowns use the server's clock, so they're right even if the visitor's clock is off.

### Design that doesn't look generated
**Decision:** a plant-schematic look: paper grey, ink, ruled sections, square indicator "lamps", one signal-orange accent, and Archivo with IBM Plex. The fonts are self-hosted.

**Why:** I checked the design against published lists of AI-generated UI tells (Inter everywhere, cyan on charcoal, rounded cards for everything, pill badges, pulsing dots) and replaced each one with a deliberate choice. The schematic look comes from my work on industrial machines. All colour pairs pass WCAG AA in both themes. Self-hosting the fonts avoids sending visitors' IP addresses to Google, which matters under GDPR.

## Being honest about the demo

- **The GitHub data is real. The task tool is simulated** so anyone can control how flaky it is. In production, `createTask` becomes a `fetch` to ClickUp, Jira or Asana, and nothing else changes.
- **Latency is simulated** for the same reason, and the code says so where it happens.
- **Storage is capped** at 200 events and 10 incidents, because the demo is public.
- **Polling only runs while someone has the dashboard open**, so an idle demo makes no GitHub calls.
- **The demo controls reset themselves between visits.** There's no login, so anyone can turn the failure rate to 100% or publish a rule that skips everything. After 3 minutes without viewers, the next visit restores the defaults, so nobody lands on a demo someone else broke.
