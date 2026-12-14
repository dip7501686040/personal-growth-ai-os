/**
 * What Meta posts to the webhook, reduced to the messages we act on. The envelope is
 * `entry[].changes[].value`, with `metadata.phone_number_id` (which of our numbers was written to),
 * `contacts[]` (the sender's profile name) and `messages[]`. Status updates (sent/delivered/read) arrive
 * on the same URL without `messages`; they are ignored.
 */

export type InboundMessage = {
  /** Meta's id for the business number that received it: how we know which organization it is for. */
  phoneNumberId: string;
  /** The customer's WhatsApp number, digits only (e.g. 919876543210). */
  from: string;
  /** Meta's message id (wamid…): the same message can be delivered more than once. */
  messageId: string;
  type: string;
  /** The words of the message: a text, a tapped button or list choice, a shared location (as a sentence), or a media caption. */
  text: string | null;
  /** A photo, voice note, video, document or sticker: the file to download, when there is one. */
  media: { id: string; mime: string | null; voice: boolean } | null;
  profileName: string | null;
};

/** Types that are not a question for the assistant (a reaction emoji, a system notice): never answered. */
export const SILENT_TYPES = new Set(["reaction", "system", "unsupported", "request_welcome", "ephemeral"]);
const MEDIA_TYPES = new Set(["image", "audio", "video", "document", "sticker"]);

/** One inbound message reduced to its words and its file. */
function readMessage(m: Record<string, unknown>, type: string): { text: string | null; media: InboundMessage["media"] } {
  const body = isObj(m[type]) ? (m[type] as Record<string, unknown>) : null;
  if (type === "text") return { text: body ? str(body.body) : null, media: null };
  if (type === "button") return { text: body ? str(body.text) : null, media: null };
  if (type === "interactive" && body) {
    const pick = isObj(body.button_reply) ? body.button_reply : isObj(body.list_reply) ? body.list_reply : null;
    return { text: pick ? str(pick.title) : null, media: null };
  }
  if (type === "location" && body) {
    const where = [str(body.name), str(body.address)].filter(Boolean).join(", ");
    const lat = typeof body.latitude === "number" ? body.latitude : null;
    const lng = typeof body.longitude === "number" ? body.longitude : null;
    const coords = lat !== null && lng !== null ? `(${lat.toFixed(5)}, ${lng.toFixed(5)})` : "";
    return { text: `[Shared a location] ${where} ${coords}`.trim(), media: null };
  }
  if (MEDIA_TYPES.has(type) && body) {
    const id = str(body.id);
    return { text: str(body.caption), media: id ? { id, mime: str(body.mime_type), voice: body.voice === true } : null };
  }
  return { text: null, media: null };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export function parseInbound(payload: unknown): InboundMessage[] {
  if (!isObj(payload) || payload.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) return [];
  const out: InboundMessage[] = [];
  for (const entry of payload.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isObj(change) || change.field !== "messages" || !isObj(change.value)) continue;
      const value = change.value;
      const phoneNumberId = isObj(value.metadata) ? str(value.metadata.phone_number_id) : null;
      if (!phoneNumberId || !Array.isArray(value.messages)) continue;
      const names = new Map<string, string>();
      if (Array.isArray(value.contacts)) {
        for (const c of value.contacts) if (isObj(c) && str(c.wa_id) && isObj(c.profile) && str(c.profile.name)) names.set(c.wa_id as string, c.profile.name as string);
      }
      for (const m of value.messages) {
        if (!isObj(m)) continue;
        const from = str(m.from);
        const messageId = str(m.id);
        const type = str(m.type) ?? "unknown";
        if (!from || !messageId || !/^\d{5,20}$/.test(from)) continue;
        out.push({
          phoneNumberId,
          from,
          messageId,
          type,
          ...readMessage(m, type),
          profileName: names.get(from) ?? null,
        });
      }
    }
  }
  return out;
}

/* ───────────────────────── account events (not customer messages) ───────────────────────── */

export type TemplateStatusEvent = { event: string; name: string; language: string; reason: string | null; templateId: string | null };
/** Meta's review of a number's display name; the number is identified by the digits Meta shows (`display_phone_number`). */
export type NameUpdateEvent = { displayPhone: string; decision: string; name: string | null; reason: string | null };

const strOrNum = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);

/** `message_template_status_update` and `phone_number_name_update` changes from a webhook call. */
export function parseAccountEvents(payload: unknown): { templates: TemplateStatusEvent[]; names: NameUpdateEvent[] } {
  const out = { templates: [] as TemplateStatusEvent[], names: [] as NameUpdateEvent[] };
  if (!isObj(payload) || payload.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) return out;
  for (const entry of payload.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isObj(change) || !isObj(change.value)) continue;
      const v = change.value;
      if (change.field === "message_template_status_update") {
        const event = str(v.event);
        const name = str(v.message_template_name);
        if (event && name) out.templates.push({ event, name, language: str(v.message_template_language) ?? "", reason: str(v.reason), templateId: strOrNum(v.message_template_id) });
      } else if (change.field === "phone_number_name_update") {
        const displayPhone = str(v.display_phone_number);
        const decision = str(v.decision);
        if (displayPhone && decision) out.names.push({ displayPhone: displayPhone.replace(/\D/g, ""), decision, name: str(v.requested_verified_name), reason: str(v.rejection_reason) });
      }
    }
  }
  return out;
}
