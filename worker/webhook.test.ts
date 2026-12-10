import { describe, expect, it, vi } from "vitest";
import { signPayload } from "./lib/signature";
import { handleIncomingWebhook } from "./webhook";

function fakeEnv(underLimit: boolean) {
  const noteRejected = vi.fn(async () => {});
  const ingest = vi.fn(async () => ({ result: "accepted" }));
  const get = vi.fn(() => ({ noteRejected, ingest }));
  const limit = vi.fn(async (_: { key: string }) => ({ success: underLimit }));
  const env = {
    WEBHOOK_SECRET: "s3cret",
    WEBHOOK_LIMITER: { limit },
    HUB: { get, idFromName: () => "main" },
  } as unknown as Env;
  return { env, get, noteRejected, limit };
}

const forged = () =>
  new Request("https://x.test/api/webhooks/github", {
    method: "POST",
    headers: { "CF-Connecting-IP": "203.0.113.9", "x-github-event": "issues", "x-hub-signature-256": "sha256=00" },
    body: "{}",
  });

describe("webhook route", () => {
  it("answers 429 over the limit without touching the Durable Object", async () => {
    const { env, get, limit } = fakeEnv(false);
    const res = await handleIncomingWebhook(forged(), env);
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(get).not.toHaveBeenCalled();
  });

  it("counts a forged request under the limit, once", async () => {
    const { env, noteRejected } = fakeEnv(true);
    const res = await handleIncomingWebhook(forged(), env);
    expect(res.status).toBe(401);
    expect(noteRejected).toHaveBeenCalledTimes(1);
  });

  it("answers a signed ping without touching the Durable Object", async () => {
    const { env, get } = fakeEnv(true);
    const req = new Request("https://x.test/api/webhooks/github", {
      method: "POST",
      headers: { "x-github-event": "ping", "x-hub-signature-256": await signPayload("s3cret", "{}") },
      body: "{}",
    });
    const res = await handleIncomingWebhook(req, env);
    expect(res.status).toBe(200);
    expect(get).not.toHaveBeenCalled();
  });
});
