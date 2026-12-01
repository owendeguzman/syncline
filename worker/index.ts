import { fromWebhook, toWebhook } from "./lib/github";
import { signPayload, verifySignature } from "./lib/signature";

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

async function handleSimulate(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { kind?: string; replayId?: string } | null;
  const kind = body?.kind;
  if (kind !== "duplicate" && kind !== "bad-signature") return json({ error: "Unknown simulate kind" }, 400);

  const snapshot = await hub(env).snapshot();
  const original = snapshot.events.find((e) => e.id === body?.replayId) ?? snapshot.events[0];
  if (!original) return json({ error: "No events yet. Wait for the first poll." }, 409);

  const { eventName, body: payload } = toWebhook(original.payload);
  const raw = JSON.stringify(payload);
  const secret = kind === "bad-signature" ? "not-the-real-secret" : env.WEBHOOK_SECRET;
  const signed = new Request(new URL("/api/webhooks/github", request.url), {
    method: "POST",
    headers: { "x-github-event": eventName, "x-hub-signature-256": await signPayload(secret, raw) },
    body: raw,
  });
  const res = await handleWebhook(signed, env);
  return json({ status: res.status, body: await res.json() });
}
