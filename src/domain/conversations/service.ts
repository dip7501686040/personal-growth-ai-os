import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";
import { deliverPending } from "@/domain/whatsapp/deliver";

/**
 * What an organization's owner (and the platform admin) sees of their customers' chats: who wrote, on which
 * channel, what was said and, for WhatsApp, whether each reply actually reached the customer.
 */

export type ConversationRow = {
  id: string;
  channel: "web" | "whatsapp";
  customer: string;
  updatedAt: Date;
  messageCount: number;
  lastMessage: string | null;
  /** WhatsApp replies that were not delivered (failed or still waiting). */
  undelivered: number;
};

/** A WhatsApp chat is keyed by the customer's number ("<number>" or "<number>:<agent>"); a web chat has no identity. */
export function customerLabel(channel: string, externalId: string): string {
  if (channel !== "whatsapp") return "Website visitor";
  const digits = externalId.split(":")[0].replace(/\D/g, "");
  return digits ? `+${digits}` : "WhatsApp customer";
}

export async function listOrganizationConversations(organizationId: string, limit = 100): Promise<ConversationRow[]> {
  const rows = await db
    .select({
      id: conversations.id,
      channel: conversations.channel,
      externalId: conversations.externalId,
      updatedAt: conversations.updatedAt,
      messageCount: sql<number>`(select count(*)::int from ${messages} m where m.conversation_id = "conversations"."id")`,
      lastMessage: sql<string | null>`(select m.content from ${messages} m where m.conversation_id = "conversations"."id" order by m.created_at desc limit 1)`,
      undelivered: sql<number>`(select count(*)::int from ${messages} m where m.conversation_id = "conversations"."id" and m.role in ('agent','owner') and m.delivered_at is null and "conversations"."channel" = 'whatsapp')`,
    })
    .from(conversations)
    .where(eq(conversations.organizationId, organizationId))
    .orderBy(desc(conversations.updatedAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel as "web" | "whatsapp",
    customer: customerLabel(r.channel, r.externalId),
    updatedAt: r.updatedAt,
    messageCount: r.messageCount,
    lastMessage: r.lastMessage,
    undelivered: r.undelivered,
  }));
}

export type DeliveryState = "sent" | "failed" | "waiting" | "n/a";

export async function getConversationDetail(organizationId: string, conversationId: string) {
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.organizationId, organizationId)))
    .limit(1);
  if (!conv) return null;
  const rows = await db.select().from(messages).where(eq(messages.conversationId, conv.id)).orderBy(asc(messages.createdAt)).limit(500);
  return {
    id: conv.id,
    channel: conv.channel as "web" | "whatsapp",
    customer: customerLabel(conv.channel, conv.externalId),
    messages: rows.map((m) => {
      const outbound = m.role === "agent" || m.role === "owner";
      const delivery: DeliveryState = conv.channel !== "whatsapp" || !outbound ? "n/a" : m.deliveredAt ? "sent" : m.deliveryError ? "failed" : "waiting";
      return { id: m.id, role: m.role, content: m.content, createdAt: m.createdAt, delivery, deliveryError: m.deliveryError };
    }),
  };
}

/**
 * Tries again to send a WhatsApp chat's replies that never went out (a wrong token that has since been fixed,
 * a passing Meta error). Replies outside WhatsApp's 24-hour window are marked failed again, with the reason.
 */
export async function resendUndelivered(organizationId: string, conversationId: string): Promise<{ sent: number; failed: number; retryable: number } | null> {
  const [conv] = await db
    .select({ id: conversations.id, channel: conversations.channel })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.organizationId, organizationId)))
    .limit(1);
  if (!conv || conv.channel !== "whatsapp") return null;
  await db
    .update(messages)
    .set({ deliveryError: null })
    .where(and(eq(messages.conversationId, conv.id), inArray(messages.role, ["agent", "owner"]), isNull(messages.deliveredAt)));
  return deliverPending(conv.id);
}
