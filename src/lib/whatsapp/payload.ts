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
  /** Only for type "text". */
  text: string | null;
  profileName: string | null;
};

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
          text: type === "text" && isObj(m.text) ? str(m.text.body) : null,
          profileName: names.get(from) ?? null,
        });
      }
    }
  }
  return out;
}
