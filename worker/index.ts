import { handleScenario, handleSimulate } from "./demo";
import { hub, json } from "./http";
import { parseRules } from "./lib/rules";
import { handleWebhook } from "./webhook";

export { SyncHub } from "./hub/SyncHub";

/** The buttons that wipe or shake the shared pipeline for everyone watching get a tighter limit. */
const HEAVY_ACTIONS = new Set(["/api/reset", "/api/rules/reset", "/api/scenarios"]);

/**
 * A browser on another site can still send a POST here. Browsers add an Origin header to those, so
 * anything with a foreign Origin is refused. Scripts send no Origin and are left to the rate limits.
 */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin === null || origin === new URL(request.url).origin;
}

/**
 * The Worker: routes HTTP requests. Static files (the React app) are served by Cloudflare's asset
 * handling before this runs; only /api/* reaches this code (see run_worker_first in wrangler.jsonc).
 *
 * Why a plain if-chain and not a router library: there are ten routes. A dependency would add more
 * to read than it saves.
 */
export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const method = request.method;

    try {
      // ---- the real integration ----
      if (method === "POST" && pathname === "/api/webhooks/github") return await handleWebhook(request, env);

      // ---- everything below changes the one shared pipeline ----
      // Every visitor watches the same pipeline, so one script looping "reset" would spoil the demo for
      // everyone else. Per-IP limits stop that; normal clicking never comes close.
      if (method === "POST") {
        if (!sameOrigin(request)) return json({ error: "Forbidden" }, 403);
        const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const limiter = HEAVY_ACTIONS.has(pathname) ? env.HEAVY_LIMITER : env.ACTION_LIMITER;
        const { success } = await limiter.limit({ key });
        if (!success) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
      }

      // ---- what the dashboard reads ----
      if (method === "GET" && pathname === "/api/state") return json(await hub(env).snapshot());

      // ---- dashboard actions ----
      if (method === "POST" && pathname === "/api/poll") return json(await hub(env).pollNow());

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

      if (method === "POST" && pathname === "/api/rules") {
        const body = (await request.json().catch(() => null)) as { rules?: unknown } | null;
        // Rules come from the browser, so they're validated and cleaned on the server too.
        const rules = parseRules(body?.rules);
        if (!rules) return json({ error: "Rules must be a list of at most 12 rules" }, 400);
        await hub(env).setRules(rules);
        return json({ ok: true, rules });
      }

      if (method === "POST" && pathname === "/api/rules/reset") {
        await hub(env).resetRules();
        return json({ ok: true });
      }

      if (method === "POST" && pathname === "/api/reset") {
        await hub(env).reset();
        return json({ ok: true });
      }

      // ---- demo buttons ----
      if (method === "POST" && pathname === "/api/simulate") return await handleSimulate(request, env);
      if (method === "POST" && pathname === "/api/scenarios") return await handleScenario(request, env);

      return json({ error: "Not found" }, 404);
    } catch (err) {
      // Log the details for us, return nothing internal to the caller.
      console.error(err);
      return json({ error: "Internal error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
