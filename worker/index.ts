import { fromWebhook, toWebhook } from "./lib/github";
import { parseRules } from "./lib/rules";
import { signPayload, verifySignature } from "./lib/signature";
import type { InboundEvent } from "./lib/types";

export { SyncHub } from "./hub";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function hub(env: Env) {
  // The whole demo shares one pipeline, so there is a single named Durable Object.
  return env.HUB.get(env.HUB.idFromName("main"));
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const method = request.method;

    try {
      if (method === "POST" && pathname === "/api/webhooks/github") return await handleWebhook(request, env);
      if (method === "GET" && pathname === "/api/state") return json(await hub(env).snapshot());
      if (method === "POST" && pathname === "/api/poll") return json(await hub(env).pollNow());
      if (method === "POST" && pathname === "/api/simulate") return await handleSimulate(request, env);
      if (method === "POST" && pathname === "/api/scenarios") return await handleScenario(request, env);
      if (method === "POST" && pathname === "/api/rules") {
        const body = (await request.json().catch(() => null)) as { rules?: unknown } | null;
        const rules = parseRules(body?.rules);
        if (!rules) return json({ error: "Rules must be a list of at most 12 rules" }, 400);
        await hub(env).setRules(rules);
        return json({ ok: true, rules });
      }
      if (method === "POST" && pathname === "/api/rules/reset") {
        await hub(env).resetRules();
        return json({ ok: true });
      }

      const retry = pathname.match(/^\/api\/events\/([^/]+)\/retry$/);
      if (method === "POST" && retry) {
        const ok = await hub(env).retry(decodeURIComponent(retry[1]));
        return ok ? json({ ok }) : json({ error: "Only dead events can be retried" }, 409);
      }
      if (method === "POST" && pathname === "/api/settings") {
        const body = (await request.json().catch(() => null)) as { failureRate?: unknown } | null;
        if (typeof body?.failureRate !== "number") return json({ error: "failureRate must be a number" }, 400);
        await hub(env).setFailureRate(body.failureRate);
        return json({ ok: true });
      }
      if (method === "POST" && pathname === "/api/reset") {
        await hub(env).reset();
        return json({ ok: true });
      }
      return json({ error: "Not found" }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: "Internal error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * Accepts real GitHub webhooks (`issues` and `pull_request` events). Point a repo's webhook here with
 * content type application/json and the same secret. Unsigned or wrongly signed requests never touch storage.
 */
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (raw.length > 200_000) return json({ error: "Payload too large" }, 413);

  const check = await verifySignature(env.WEBHOOK_SECRET, raw, request.headers.get("x-hub-signature-256"));
  if (!check.ok) {
    await hub(env).noteRejected();
    return json({ error: `Invalid signature (${check.reason})` }, 401);
  }

  const eventName = request.headers.get("x-github-event");
  if (eventName === "ping") return json({ result: "pong" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "Body is not JSON" }, 400);
  }
  const event = fromWebhook(eventName, parsed);
  // Other events and actions (closed, labeled…) are fine to receive. We just don't sync them.
  if (!event) return json({ result: "ignored" });

  const { result } = await hub(env).ingest(event);
  // 200 for duplicates too: the sender did nothing wrong and shouldn't retry.
  return json({ result }, result === "accepted" ? 202 : 200);
}

// ---------- Demo buttons ----------
// The browser can't hold the webhook secret, so "resend" and "forged signature" ask the Worker to play GitHub:
// it rebuilds a real stored event as a GitHub webhook and sends it through the exact handler a real one uses.

/** Rebuild a stored event as a GitHub webhook and send it through the real handler, signed with `secret`. */
async function sendAsWebhook(request: Request, env: Env, event: InboundEvent, secret: string): Promise<Response> {
  const { eventName, body } = toWebhook(event);
  const raw = JSON.stringify(body);
  const signed = new Request(new URL("/api/webhooks/github", request.url), {
    method: "POST",
    headers: { "x-github-event": eventName, "x-hub-signature-256": await signPayload(secret, raw) },
    body: raw,
  });
  return handleWebhook(signed, env);
}

async function handleSimulate(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { kind?: string; replayId?: string } | null;
  const kind = body?.kind;
  if (kind !== "duplicate" && kind !== "bad-signature") return json({ error: "Unknown simulate kind" }, 400);

  const snapshot = await hub(env).snapshot();
  const original = snapshot.events.find((e) => e.id === body?.replayId) ?? snapshot.events[0];
  if (!original) return json({ error: "No events yet. Wait for the first poll." }, 409);

  const secret = kind === "bad-signature" ? "not-the-real-secret" : env.WEBHOOK_SECRET;
  const res = await sendAsWebhook(request, env, original.payload, secret);
  return json({ status: res.status, body: await res.json() });
}

/**
 * Chaos scenarios. Outage and rate-limit storm run inside the Durable Object.
 * The webhook attack runs here, because forging and replaying webhooks needs the Worker's own handler:
 * 10 webhooks signed with the wrong secret, then 10 correctly signed replays of events we already have.
 */
async function handleScenario(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { kind?: string } | null;
  if (body?.kind === "outage" || body?.kind === "ratelimit") {
    const result = await hub(env).startScenario(body.kind);
    return result.ok ? json({ ok: true }) : json({ error: result.error }, 409);
  }
  if (body?.kind !== "attack") return json({ error: "Unknown scenario" }, 400);

  const snapshot = await hub(env).snapshot();
  if (snapshot.incidents.some((i) => i.status !== "resolved")) return json({ error: "A scenario is already running." }, 409);
  const targets = snapshot.events.slice(0, 10);
  if (targets.length < 3) return json({ error: "Wait for a few events to arrive, then try again." }, 409);

  const startedAt = Date.now();
  let rejected = 0;
  let duplicates = 0;
  let stored = 0;
  for (let i = 0; i < 10; i++) {
    const target = targets[i % targets.length].payload;
    const forged = await sendAsWebhook(request, env, target, `attacker-guess-${i}`);
    if (forged.status === 401) rejected++;
    else stored++;
    const replay = await sendAsWebhook(request, env, target, env.WEBHOOK_SECRET);
    const result = ((await replay.json()) as { result?: string }).result;
    if (result === "duplicate") duplicates++;
    else if (result === "accepted" || result === "skipped") stored++;
  }
  await hub(env).recordAttack({ startedAt, rejected, duplicates, stored });
  return json({ ok: true });
}
