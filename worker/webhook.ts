import { fromWebhook } from "./lib/github";
import { verifySignature } from "./lib/signature";
import { hub, json } from "./http";

/** Real GitHub deliveries are well under this; anything bigger is refused before it's parsed. */
const MAX_BODY_BYTES = 200_000;

/**
 * The public entry point for POST /api/webhooks/github: a per-IP limit first, then handleWebhook.
 *
 * Why a limit on a signed route: a forged request is refused, but the refusal is still counted in the
 * shared Durable Object. Over the limit, the answer is a 429 that touches no storage at all. GitHub's
 * own deliveries come from a handful of GitHub addresses, so the limit is set well above what 12 busy
 * repos send in a minute.
 */
export async function handleIncomingWebhook(request: Request, env: Env): Promise<Response> {
  const { success } = await env.WEBHOOK_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
  if (!success) return json({ error: "Too many requests" }, 429);
  return handleWebhook(request, env);
}

/**
 * POST /api/webhooks/github accepts real GitHub `issues` and `pull_request` webhooks.
 * Point a repo's webhook here with content type application/json and the same secret.
 *
 * The order matters, and each step is the cheapest possible rejection:
 *   1. size check: don't read a huge body
 *   2. signature check: nothing unsigned or forged touches storage, or even gets parsed as JSON
 *   3. parse and validate: only "opened" issues and PRs become events
 *   4. store: duplicates are answered 200 so GitHub doesn't keep retrying something we already have
 */
export async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);

  // The signature is checked against the raw text, exactly as received. Re-serialising parsed JSON
  // could change whitespace or key order and break a valid signature.
  const check = await verifySignature(env.WEBHOOK_SECRET, raw, request.headers.get("x-hub-signature-256"));
  if (!check.ok) {
    await hub(env).noteRejected();
    return json({ error: `Invalid signature (${check.reason})` }, 401);
  }

  const eventName = request.headers.get("x-github-event");
  if (eventName === "ping") return json({ result: "pong" }); // GitHub sends this when a webhook is created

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
  return json({ result }, result === "accepted" ? 202 : 200);
}
