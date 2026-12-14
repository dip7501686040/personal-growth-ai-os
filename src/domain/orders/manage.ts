import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { notifyConversation } from "@/execution-plane/graph/dispatch";
import { deliverPending } from "@/domain/whatsapp/deliver";
import { messageTemplate, type MessageTemplate, type TemplateKey } from "@/domain/whatsapp/templates";
import { db } from "@/lib/db";
import { agentRuns, approvals, catalogItems, messages, orders, type Organization } from "@/lib/db/schema";
import { orderRef } from "./service";

/** Owner-side order management. Every function filters by the organization the caller was authorised for. */

export type OrderDecision = "accept" | "reject" | "preparing" | "ready" | "complete" | "cancel";
type Status = typeof orders.$inferSelect.status;

const TRANSITIONS: Record<OrderDecision, { from: Status[]; to: Status }> = {
  accept: { from: ["pending"], to: "accepted" },
  reject: { from: ["pending"], to: "rejected" },
  preparing: { from: ["accepted"], to: "preparing" },
  ready: { from: ["accepted", "preparing"], to: "ready" },
  complete: { from: ["ready", "accepted", "preparing"], to: "completed" },
  cancel: { from: ["pending", "accepted", "preparing", "ready"], to: "cancelled" },
};

/** What the customer is told in their chat when the organization acts. */
function customerMessage(organization: Organization, d: OrderDecision, ref: string, fulfillment: string, timedOut = false): string | null {
  if (timedOut) return `Sorry — ${organization.name} didn't get back to you about order ${ref}, so it hasn't been accepted. Please message us if you'd still like it.`;
  switch (d) {
    case "accept":
      return `Good news — ${organization.name} accepted your order ${ref}. We'll let you know when it's ready.`;
    case "reject":
      return `Sorry — ${organization.name} couldn't take your order ${ref}. Please message us if you'd like to try something else.`;
    case "ready":
      return `Your order ${ref} is ready${fulfillment === "delivery" ? " and on its way" : " for pickup"}.`;
    case "cancel":
      return `${organization.name} cancelled your order ${ref}. Please message us if you have questions.`;
    default:
      return null;
  }
}

/** The approved-template version of customerMessage, for WhatsApp chats past the 24-hour window. */
function customerTemplate(organization: Organization, d: OrderDecision, ref: string, timedOut = false): MessageTemplate | null {
  const key: TemplateKey | null = timedOut ? "order_unanswered" : d === "accept" ? "order_accepted" : d === "reject" ? "order_rejected" : d === "ready" ? "order_ready" : d === "cancel" ? "order_cancelled" : null;
  return key ? messageTemplate(key, [organization.name, ref]) : null;
}

export async function decideOrder(
  organization: Organization,
  orderId: string,
  decision: OrderDecision,
  opts: { timedOut?: boolean } = {},
): Promise<{ ok: true; runId: string | null } | { ok: false; message: string }> {
  const t = TRANSITIONS[decision];
  const [o] = await db.select().from(orders).where(and(eq(orders.organizationId, organization.id), eq(orders.id, orderId))).limit(1);
  if (!o) return { ok: false, message: "Order not found." };
  if (!t.from.includes(o.status)) return { ok: false, message: `A ${o.status} order can't be changed that way.` };

  // The status check in the WHERE makes two quick clicks (or the customer cancelling meanwhile) safe.
  const [changed] = await db
    .update(orders)
    .set({ status: t.to, updatedAt: new Date() })
    .where(and(eq(orders.id, o.id), eq(orders.organizationId, organization.id), eq(orders.status, o.status)))
    .returning({ id: orders.id });
  if (!changed) return { ok: false, message: "This order just changed. Refresh and try again." };

  if (o.status === "pending") {
    await db
      .update(approvals)
      .set({ status: decision === "accept" ? "approved" : "rejected", decidedAt: new Date(), feedback: `Owner: ${decision}` })
      .where(and(eq(approvals.organizationId, organization.id), eq(approvals.actionType, "accept_order"), eq(approvals.status, "pending"), sql`${approvals.context}->>'orderId' = ${o.id}`));
    if (o.agentRunId)
      await db
        .update(agentRuns)
        .set({ status: "completed", finishedAt: new Date() })
        .where(and(eq(agentRuns.id, o.agentRunId), eq(agentRuns.organizationId, organization.id), eq(agentRuns.status, "waiting_for_approval")));
  }

  const text = o.conversationId ? customerMessage(organization, decision, orderRef(o.id), o.fulfillment, opts.timedOut) : null;
  if (text && o.conversationId) {
    const template = customerTemplate(organization, decision, orderRef(o.id), opts.timedOut);
    await db.insert(messages).values({ organizationId: organization.id, conversationId: o.conversationId, role: "owner", content: text, template });
    await notifyConversation(o.conversationId);
    // A WhatsApp customer gets the decision there too (a no-op for web chats).
    await deliverPending(o.conversationId).catch((e) => console.error("[whatsapp] delivery failed", e));
  }
  return { ok: true, runId: o.agentRunId ?? null };
}

/* ───────────────────────── catalog ───────────────────────── */

export const catalogInputSchema = z.object({
  name: z.string().trim().min(2, "Give the item a name.").max(80),
  description: z.string().trim().max(300).optional(),
  category: z.string().trim().max(40).optional(),
  /** Whole currency units in the form; stored as minor units. */
  price: z.number({ error: "Enter a price." }).min(0, "Price can't be negative.").max(1_000_000),
});

export async function saveCatalogItem(organization: Organization, input: z.infer<typeof catalogInputSchema>, itemId?: string) {
  const values = {
    name: input.name,
    description: input.description || null,
    category: input.category || null,
    priceMinor: Math.round(input.price * 100),
  };
  if (itemId) {
    await db.update(catalogItems).set(values).where(and(eq(catalogItems.id, itemId), eq(catalogItems.organizationId, organization.id)));
    return itemId;
  }
  const [row] = await db.insert(catalogItems).values({ organizationId: organization.id, ...values }).returning({ id: catalogItems.id });
  return row.id;
}

export async function setItemAvailable(organization: Organization, itemId: string, available: boolean) {
  await db.update(catalogItems).set({ available }).where(and(eq(catalogItems.id, itemId), eq(catalogItems.organizationId, organization.id)));
}

export async function listAllCatalog(organizationId: string) {
  return db.select().from(catalogItems).where(eq(catalogItems.organizationId, organizationId)).orderBy(desc(catalogItems.available), catalogItems.category, catalogItems.name);
}
