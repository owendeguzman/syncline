import { parseCrmEvent } from "./lib/mapping";
import { signPayload, verifySignature } from "./lib/signature";
import type { CrmEvent, CrmEventType } from "./lib/types";

export { SyncHub } from "./hub";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function hub(env: Env) {
  // The whole demo shares one pipeline, so there is a single named Durable Object.
  return env.HUB.get(env.HUB.idFromName("main"));
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    try {
      if (method === "POST" && pathname === "/api/webhooks/crm") return await handleWebhook(request, env);
      if (method === "GET" && pathname === "/api/state") return json(await hub(env).snapshot());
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

/** The public webhook endpoint. Anything without a valid, fresh signature is rejected before it touches storage. */
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (raw.length > 10_000) return json({ error: "Payload too large" }, 413);

  const check = await verifySignature(
    env.WEBHOOK_SECRET,
    raw,
    request.headers.get("x-crm-signature"),
    Math.floor(Date.now() / 1000),
  );
  if (!check.ok) return json({ error: `Invalid signature (${check.reason})` }, 401);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "Body is not JSON" }, 400);
  }
  const event = parseCrmEvent(parsed);
  if (!event) return json({ error: "Body is not a valid CRM event" }, 422);

  const { result } = await hub(env).ingest(event);
  // 200 for duplicates as well: the sender did nothing wrong and shouldn't keep retrying.
  return json({ result }, result === "accepted" ? 202 : 200);
}

// ---------- Demo traffic ----------
// The browser can't hold the webhook secret, so the "simulate" buttons ask the Worker to play the CRM:
// it builds an event, signs it and sends it through the exact same handler a real webhook would use.

const COMPANIES = ["Nordlys Logistik", "Havn & Co", "Kobber Energi", "Fjord Freight", "Lindholm Retail", "Brink Medical"];
const CONTACTS = ["Mette Holm", "Jonas Berg", "Sara Lind", "Ali Hassan", "Freja Dahl", "Mikkel Juhl"];

const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

function fakeEvent(type: CrmEventType): CrmEvent {
  return {
    id: `evt_${crypto.randomUUID().slice(0, 12)}`,
    type,
    occurredAt: new Date().toISOString(),
    data: {
      company: pick(COMPANIES),
      contact: pick(CONTACTS),
      ...(type === "deal.won" ? { amountDkk: Math.round(20 + Math.random() * 230) * 1_000 } : {}),
    },
  };
}

type SimulateKind = CrmEventType | "duplicate" | "bad-signature" | "burst";

async function handleSimulate(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { kind?: SimulateKind; replayId?: string } | null;
  const kind = body?.kind;

  const send = async (event: CrmEvent, secret = env.WEBHOOK_SECRET) => {
    const raw = JSON.stringify(event);
    const signed = new Request(new URL("/api/webhooks/crm", request.url), {
      method: "POST",
      headers: { "x-crm-signature": await signPayload(secret, raw, Math.floor(Date.now() / 1000)) },
      body: raw,
    });
    const res = await handleWebhook(signed, env);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  switch (kind) {
    case "deal.won":
    case "deal.lost":
    case "contact.created":
      return json(await send(fakeEvent(kind)));
    case "burst": {
      const types: CrmEventType[] = ["deal.won", "contact.created", "deal.lost"];
      for (let i = 0; i < 10; i++) await send(fakeEvent(pick(types)));
      return json({ status: 202, body: { result: "10 events sent" } });
    }
    case "duplicate": {
      const snapshot = await hub(env).snapshot();
      const original = snapshot.events.find((e) => e.id === body?.replayId) ?? snapshot.events[0];
      if (!original) return json({ error: "Send an event first" }, 409);
      return json(await send(original.payload));
    }
    case "bad-signature":
      return json(await send(fakeEvent("deal.won"), "not-the-real-secret"));
    default:
      return json({ error: "Unknown simulate kind" }, 400);
  }
}
