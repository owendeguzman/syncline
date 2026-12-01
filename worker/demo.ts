import { hub, json } from "./http";
import { toWebhook } from "./lib/github";
import { signPayload } from "./lib/signature";
import type { InboundEvent } from "./lib/types";
import { handleWebhook } from "./webhook";

/**
 * The demo buttons that need to "be GitHub": resend an event, send a forged one, and the webhook attack.
 *
 * Why they run on the server: the browser can't hold the webhook secret. So the Worker rebuilds a stored
 * event as a real GitHub webhook, signs it (or deliberately mis-signs it), and sends it through the exact
 * same handleWebhook a real delivery goes through. The demo exercises production code, not a shortcut.
 */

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

/** POST /api/simulate { kind: "duplicate" | "bad-signature", replayId? } */
export async function handleSimulate(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { kind?: string; replayId?: string } | null;
  const kind = body?.kind;
  if (kind !== "duplicate" && kind !== "bad-signature") return json({ error: "Unknown simulate kind" }, 400);

  const { events } = await hub(env).snapshot();
  const original = events.find((e) => e.id === body?.replayId) ?? events[0];
  if (!original) return json({ error: "No events yet. Wait for the first poll." }, 409);

  const secret = kind === "bad-signature" ? "not-the-real-secret" : env.WEBHOOK_SECRET;
  const res = await sendAsWebhook(request, env, original.payload, secret);
  return json({ status: res.status, body: await res.json() });
}

/**
 * POST /api/scenarios { kind: "outage" | "ratelimit" | "attack" }
 * Outage and rate-limit storm run inside the Durable Object. The attack runs here: 10 webhooks signed
 * with guessed secrets, then 10 correctly signed replays of events Syncline already has.
 */
export async function handleScenario(request: Request, env: Env): Promise<Response> {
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

  const tally = { startedAt: Date.now(), rejected: 0, duplicates: 0, stored: 0 };
  for (let i = 0; i < 10; i++) {
    const target = targets[i % targets.length].payload;

    const forged = await sendAsWebhook(request, env, target, `attacker-guess-${i}`);
    if (forged.status === 401) tally.rejected++;
    else tally.stored++;

    const replay = await sendAsWebhook(request, env, target, env.WEBHOOK_SECRET);
    const { result } = (await replay.json()) as { result?: string };
    if (result === "duplicate") tally.duplicates++;
    else if (result === "accepted" || result === "skipped") tally.stored++;
  }

  await hub(env).recordAttack(tally);
  return json({ ok: true });
}
