import { env } from "@/lib/env";

/**
 * Sending through the WhatsApp Cloud API: `POST /<phone_number_id>/messages` on the Graph API with the
 * platform's access token. Only free-form text, which Meta allows inside the 24 hours after the customer's
 * last message (the window is checked by the caller, see domain/whatsapp/deliver.ts).
 */

export type SendResult =
  | { ok: true; id: string | null }
  /** `permanent`: Meta refused it for good (bad number, outside the window…) — retrying won't help. */
  | { ok: false; permanent: boolean; error: string };

export type WhatsAppSender = (m: { phoneNumberId: string; to: string; body: string }) => Promise<SendResult>;

const MAX_BODY = 4000; // the API limit is 4096 characters

export const graphSender: WhatsAppSender = async ({ phoneNumberId, to, body }) => {
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, permanent: false, error: "WHATSAPP_ACCESS_TOKEN is not set" };
  if (!/^\d{5,20}$/.test(phoneNumberId)) return { ok: false, permanent: true, error: "invalid phone number id" };
  const version = env.WHATSAPP_GRAPH_VERSION ?? "v23.0";
  try {
    const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { body: body.length > MAX_BODY ? `${body.slice(0, MAX_BODY - 1)}…` : body, preview_url: false },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } } | null;
    if (res.ok) return { ok: true, id: json?.messages?.[0]?.id ?? null };
    const error = `HTTP ${res.status}${json?.error ? ` — ${json.error.code ?? ""} ${json.error.message ?? ""}`.trimEnd() : ""}`;
    // Rate limits and server errors are worth retrying; a 4xx is Meta saying no.
    return { ok: false, permanent: res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408, error };
  } catch (e) {
    return { ok: false, permanent: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const KEY = Symbol.for("personal-growth-ai-os.whatsappSender");
/** Tests (and scripts) swap the sender; nothing else should. */
export function setWhatsAppSender(s: WhatsAppSender | undefined) {
  (globalThis as unknown as Record<symbol, WhatsAppSender | undefined>)[KEY] = s;
}
export function getWhatsAppSender(): WhatsAppSender {
  return (globalThis as unknown as Record<symbol, WhatsAppSender | undefined>)[KEY] ?? graphSender;
}
