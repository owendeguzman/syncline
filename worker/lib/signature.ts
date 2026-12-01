// Webhook signatures in GitHub's format: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>`.
// Replays are handled by de-duplication on the event id rather than a timestamp, because GitHub doesn't sign one.

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time compare so the check doesn't leak how many characters matched. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signPayload(secret: string, body: string): Promise<string> {
  return `sha256=${await hmacHex(secret, body)}`;
}

export type SignatureResult = { ok: true } | { ok: false; reason: "missing" | "malformed" | "mismatch" };

export async function verifySignature(secret: string, body: string, header: string | null): Promise<SignatureResult> {
  if (!header) return { ok: false, reason: "missing" };
  const match = /^sha256=([0-9a-f]{64})$/.exec(header.trim());
  if (!match) return { ok: false, reason: "malformed" };
  return safeEqual(await hmacHex(secret, body), match[1]) ? { ok: true } : { ok: false, reason: "mismatch" };
}
