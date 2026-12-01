import { describe, expect, it } from "vitest";
import { signPayload, verifySignature } from "./signature";

const secret = "test-secret";
const body = JSON.stringify({ action: "opened" });

describe("webhook signatures (GitHub's X-Hub-Signature-256 format)", () => {
  it("matches GitHub's documented example", async () => {
    // From GitHub's docs on validating webhook deliveries.
    expect(await signPayload("It's a Secret to Everybody", "Hello, World!")).toBe(
      "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    );
  });

  it("accepts a body signed with the right secret", async () => {
    expect(await verifySignature(secret, body, await signPayload(secret, body))).toEqual({ ok: true });
  });

  it("rejects a wrong secret", async () => {
    expect(await verifySignature(secret, body, await signPayload("other", body))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects a body that was changed after signing", async () => {
    expect(await verifySignature(secret, body + " ", await signPayload(secret, body))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects missing and malformed headers", async () => {
    expect(await verifySignature(secret, body, null)).toEqual({ ok: false, reason: "missing" });
    expect(await verifySignature(secret, body, "sha1=abc")).toEqual({ ok: false, reason: "malformed" });
  });
});
