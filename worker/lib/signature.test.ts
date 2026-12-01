import { describe, expect, it } from "vitest";
import { signPayload, verifySignature } from "./signature";

const secret = "test-secret";
const body = JSON.stringify({ id: "evt_1" });
const now = 1_800_000_000;

describe("webhook signatures", () => {
  it("accepts a body signed with the right secret", async () => {
    const header = await signPayload(secret, body, now);
    expect(await verifySignature(secret, body, header, now)).toEqual({ ok: true });
  });

  it("rejects a wrong secret", async () => {
    const header = await signPayload("other", body, now);
    expect(await verifySignature(secret, body, header, now)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects a body that was changed after signing", async () => {
    const header = await signPayload(secret, body, now);
    expect(await verifySignature(secret, body + " ", header, now)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects old signatures so requests can't be replayed", async () => {
    const header = await signPayload(secret, body, now - 600);
    expect(await verifySignature(secret, body, header, now)).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects missing and malformed headers", async () => {
    expect(await verifySignature(secret, body, null, now)).toEqual({ ok: false, reason: "missing" });
    expect(await verifySignature(secret, body, "garbage", now)).toEqual({ ok: false, reason: "malformed" });
  });
});
