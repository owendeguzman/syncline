import { handleScenario, handleSimulate } from "./demo";
import { hub, json, readJson } from "./http";
import { EVENT_ID } from "./lib/github";
import { parseRules } from "./lib/rules";
import { handleIncomingWebhook } from "./webhook";

export { SyncHub } from "./hub/SyncHub";

/** The buttons that wipe or shake the shared pipeline for everyone watching get a tighter limit. */
/** The largest dashboard request is a rule list of at most 12 rules, well under this. */
const MAX_ACTION_BYTES = 16 * 1024;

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
      if (method === "POST" && pathname === "/api/webhooks/github") return await handleIncomingWebhook(request, env);

      // ---- everything below changes the one shared pipeline ----
      // Every visitor watches the same pipeline, so one script looping "reset" would spoil the demo for
      // everyone else. Per-IP limits stop that; normal clicking never comes close.
      if (method === "POST") {
        if (!sameOrigin(request)) return json({ error: "Forbidden" }, 403);
        // The dashboard only ever sends small JSON bodies. Anything else is refused before it's parsed.
        if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: "Send JSON" }, 415);
        if (Number(request.headers.get("content-length") ?? 0) > MAX_ACTION_BYTES) return json({ error: "Request too large" }, 413);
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
        // Ids are plain ASCII ("gh_123"), so anything else is refused here instead of being decoded.
        if (!EVENT_ID.test(retry[1])) return json({ error: "Unknown event id" }, 400);
        const ok = await hub(env).retry(retry[1]);
        return ok ? json({ ok }) : json({ error: "Only dead events can be retried" }, 409);
      }

      if (method === "POST" && pathname === "/api/settings") {
        const body = (await readJson(request)) as { failureRate?: unknown } | null;
        if (typeof body?.failureRate !== "number") return json({ error: "failureRate must be a number" }, 400);
        await hub(env).setFailureRate(body.failureRate);
        return json({ ok: true });
      }

      if (method === "POST" && pathname === "/api/rules") {
        const body = (await readJson(request)) as { rules?: unknown } | null;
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
