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

/** A template message: used to start (or restart) a conversation after the 24-hour reply window. */
export type TemplateSend = { name: string; language: string; params: string[] };

/** Free-form text (`body`), or an approved template when `template` is given (then `body` is only the readable copy). */
export type WhatsAppSender = (m: { phoneNumberId: string; to: string; body: string; template?: TemplateSend }) => Promise<SendResult>;

const MAX_BODY = 4000; // the API limit is 4096 characters

/**
 * Rate limits and server errors are worth retrying, and so is a rejected access token (HTTP 401, Meta code 190):
 * the owner can fix that (a new token) and the customer's reply must not be lost meanwhile. Any other 4xx is
 * Meta saying no to this message for good.
 */
export function isPermanentFailure(status: number, metaCode?: number): boolean {
  if (status === 401 || metaCode === 190) return false;
  return status >= 400 && status < 500 && status !== 429 && status !== 408;
}

/** The JSON Meta expects for a template with positional {{1}}… body variables. */
export function templatePayload(to: string, t: TemplateSend) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: t.name,
      language: { code: t.language },
      ...(t.params.length ? { components: [{ type: "body", parameters: t.params.map((text) => ({ type: "text", text })) }] } : {}),
    },
  };
}

export const graphSender: WhatsAppSender = async ({ phoneNumberId, to, body, template }) => {
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, permanent: false, error: "WHATSAPP_ACCESS_TOKEN is not set" };
  if (!/^\d{5,20}$/.test(phoneNumberId)) return { ok: false, permanent: true, error: "invalid phone number id" };
  const version = env.WHATSAPP_GRAPH_VERSION ?? "v23.0";
  try {
    const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(
        template
          ? templatePayload(to, template)
          : {
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to,
              type: "text",
              text: { body: body.length > MAX_BODY ? `${body.slice(0, MAX_BODY - 1)}…` : body, preview_url: false },
            },
      ),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } } | null;
    if (res.ok) return { ok: true, id: json?.messages?.[0]?.id ?? null };
    const error = `HTTP ${res.status}${json?.error ? ` — ${json.error.code ?? ""} ${json.error.message ?? ""}`.trimEnd() : ""}`;
    return { ok: false, permanent: isPermanentFailure(res.status, json?.error?.code), error };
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
