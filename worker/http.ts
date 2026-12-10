import type { SyncHub } from "./hub/SyncHub";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

/**
 * The single pipeline. Why one named object ("main"): the whole demo shares one pipeline, so every request
 * must reach the same Durable Object instance. idFromName always returns the same id for the same name.
 */
export function hub(env: Env): DurableObjectStub<SyncHub> {
  return env.HUB.get(env.HUB.idFromName("main"));
}

/**
 * Reads a JSON body, but gives up past maxBytes. The Content-Length check in the router is a fast
 * path; a chunked body has no length, so the cap is enforced here on the text itself too.
 * Returns null for anything too large or not valid JSON; each route already answers null with a 400.
 */
export async function readJson(request: Request, maxBytes = 16 * 1024): Promise<unknown> {
  const text = await request.text().catch(() => "");
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
