import { and, asc, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";
import { getWhatsAppSender, type TemplateSend, type WhatsAppSender } from "@/lib/whatsapp/client";
import { approvedTemplate, isTemplateKey, type MessageTemplate } from "./templates";

/**
 * Hands the agent's and the owner's messages in a WhatsApp conversation to WhatsApp.
 *
 * Messages are saved first and sent from here, so a send that fails never loses the reply: it stays
 * undelivered and is retried (the nightly cleanup also calls retryUndelivered). WhatsApp allows free-form
 * text only within 24 hours of the customer's last message; later ones need an approved template, which isn't
 * built yet, so those are marked with the reason instead of being retried forever.
 */

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
const OUTSIDE_WINDOW = "outside WhatsApp's 24-hour reply window (needs an approved message template)";

export type DeliverResult = { sent: number; failed: number; retryable: number };
const NONE: DeliverResult = { sent: 0, failed: 0, retryable: 0 };

export async function deliverPending(conversationId: string, opts: { now?: Date; sender?: WhatsAppSender } = {}): Promise<DeliverResult> {
  const now = opts.now ?? new Date();
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId)).limit(1);
  if (!conv || conv.channel !== "whatsapp" || !conv.channelAccount) {
    console.info("[whatsapp] deliver skipped: not a WhatsApp conversation with a channel account");
    return NONE;
  }
  const to = conv.externalId.split(":")[0];

  const pending = await db
    .select({ id: messages.id, content: messages.content, template: messages.template })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), inArray(messages.role, ["agent", "owner"]), isNull(messages.deliveredAt), isNull(messages.deliveryError)))
    .orderBy(asc(messages.createdAt))
    .limit(20);
  if (pending.length === 0) {
    console.info("[whatsapp] deliver: nothing pending");
    return NONE;
  }

  const [lastCustomer] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), eq(messages.role, "customer")))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const inWindow = !!lastCustomer && now.getTime() - lastCustomer.at.getTime() <= SERVICE_WINDOW_MS;
  const send = opts.sender ?? getWhatsAppSender();

  const result = { sent: 0, failed: 0, retryable: 0 };
  for (const m of pending) {
    // Outside the window only an approved template may be sent; the decision messages carry one.
    let template: TemplateSend | undefined;
    if (!inWindow) {
      const t = m.template as MessageTemplate | null;
      const approved = t && isTemplateKey(t.key) ? await approvedTemplate(t.key) : null;
      if (!t || !approved) {
        console.warn("[whatsapp] deliver: outside the 24-hour reply window and no approved template", { template: t?.key ?? null });
        const why = t ? `${OUTSIDE_WINDOW}: template "${t.key}" is not approved yet` : OUTSIDE_WINDOW;
        await db.update(messages).set({ deliveryError: why }).where(eq(messages.id, m.id));
        result.failed++;
        continue;
      }
      template = { name: approved.name, language: approved.language, params: t.params };
      console.info("[whatsapp] deliver: outside the 24-hour window, sending as a template", { template: t.key });
    }
    // Claim the message before sending so two callers (a retry and the original) can't both send it.
    const claimed = await db.update(messages).set({ deliveredAt: now }).where(and(eq(messages.id, m.id), isNull(messages.deliveredAt))).returning({ id: messages.id });
    if (claimed.length === 0) continue;
    const out = await send({ phoneNumberId: conv.channelAccount, to, body: m.content, ...(template ? { template } : {}) });
    if (out.ok) {
      console.info("[whatsapp] deliver: sent");
      result.sent++;
      continue;
    }
    // Meta's error code and text only (no phone numbers or message content), so a refused send is visible in the logs.
    console.error(`[whatsapp] deliver: Meta refused the send (${out.permanent ? "permanent" : "will retry"}): ${out.error.slice(0, 300)}`);
    if (out.permanent) {
      await db.update(messages).set({ deliveredAt: null, deliveryError: out.error.slice(0, 300) }).where(eq(messages.id, m.id));
      result.failed++;
    } else {
      // Put it back for a retry, and keep the order: later messages wait behind it.
      await db.update(messages).set({ deliveredAt: null }).where(eq(messages.id, m.id));
      console.error(`[whatsapp] send failed, will retry: ${out.error}`);
      result.retryable++;
      break;
    }
  }
  return result;
}

/** The safety net for sends that failed for a passing reason: tries every WhatsApp chat that still has something waiting. */
export async function retryUndelivered(now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - SERVICE_WINDOW_MS);
  const rows = await db
    .selectDistinct({ id: messages.conversationId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        eq(conversations.channel, "whatsapp"),
        inArray(messages.role, ["agent", "owner"]),
        isNull(messages.deliveredAt),
        isNull(messages.deliveryError),
        gte(messages.createdAt, since),
      ),
    )
    .limit(50);
  let sent = 0;
  for (const r of rows) sent += (await deliverPending(r.id, { now })).sent;
  return sent;
}

