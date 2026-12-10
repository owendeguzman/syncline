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
