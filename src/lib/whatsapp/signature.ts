/**
 * Meta signs every webhook call: `X-Hub-Signature-256: sha256=<hex>`, an HMAC-SHA256 of the raw request body
 * keyed with the app secret. Anything unsigned or wrongly signed is not from Meta and must not reach the agent.
 * Web Crypto, so it runs the same on Workers and Node.
 */

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signBody(rawBody: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `sha256=${toHex(await crypto.subtle.sign("HMAC", key, enc.encode(rawBody)))}`;
}

/** Compares without stopping at the first difference, so timing doesn't leak the signature. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(rawBody: string, header: string | null, appSecret: string | undefined): Promise<boolean> {
  if (!appSecret || !header) return false;
  return safeEqual(await signBody(rawBody, appSecret), header.trim().toLowerCase());
}
