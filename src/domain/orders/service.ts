import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRuns, approvals, catalogItems, orderItems, orders, organizationCustomers, type Organization } from "@/lib/db/schema";
import { settingsOf } from "@/domain/booking/settings";
import { pendingLimitReached } from "@/domain/usage/guards";
import { fail, normalizePhone, upsertCustomer, validateCustomer, type Fail } from "@/domain/booking/service";

/**
 * Order logic for one organization. Prices always come from the catalog row in the database —
 * never from the model or the customer — and the total is computed here.
 */

export const orderRef = (id: string) => id.slice(0, 8).toUpperCase();

export const MAX_LINES = 15;
export const MAX_QTY = 50;

export type OrderLineInput = { itemId: string; quantity: number };
export type PricedLine = { itemId: string; name: string; unitMinor: number; quantity: number; lineMinor: number };
export type Priced = { lines: PricedLine[]; totalMinor: number };

export async function listCatalog(organizationId: string) {
  return db
    .select()
    .from(catalogItems)
    .where(and(eq(catalogItems.organizationId, organizationId), eq(catalogItems.available, true)))
    .orderBy(catalogItems.category, catalogItems.name);
}

/** Looks the items up in this organization's catalog and totals them. */
export async function priceOrder(organization: Organization, input: OrderLineInput[]): Promise<({ ok: true } & Priced) | Fail> {
  if (input.length === 0) return fail("empty_order", "The order has no items.");
  if (input.length > MAX_LINES) return fail("empty_order", `At most ${MAX_LINES} different items per order.`);
  // The same item twice is one line.
  const qty = new Map<string, number>();
  for (const l of input) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QTY) return fail("invalid_quantity", `Quantity must be a whole number from 1 to ${MAX_QTY}.`);
    qty.set(l.itemId, (qty.get(l.itemId) ?? 0) + l.quantity);
  }
  const ids = [...qty.keys()];
  if (ids.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) return fail("unknown_item", "An item id isn't valid. Call list_catalog for the real ids.");
  const rows = await db.select().from(catalogItems).where(and(eq(catalogItems.organizationId, organization.id), inArray(catalogItems.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const lines: PricedLine[] = [];
  for (const [id, q] of qty) {
    const item = byId.get(id);
    if (!item) return fail("unknown_item", "An item id doesn't exist in this business's catalog. Call list_catalog for the real ids.");
    if (!item.available) return fail("item_unavailable", `${item.name} isn't available right now.`);
    if (q > MAX_QTY) return fail("invalid_quantity", `At most ${MAX_QTY} of one item.`);
    lines.push({ itemId: id, name: item.name, unitMinor: item.priceMinor, quantity: q, lineMinor: item.priceMinor * q });
  }
  const totalMinor = lines.reduce((n, l) => n + l.lineMinor, 0);
  const min = Math.round(settingsOf(organization).minimum_order_amount * 100);
  if (totalMinor < min) return fail("below_minimum", `The minimum order is ${(min / 100).toFixed(2)} ${organization.currency}.`);
  return { ok: true, lines, totalMinor };
}

export type PlaceOrderInput = {
  lines: OrderLineInput[];
  customerName: string;
  customerPhone: string;
  fulfillment: "pickup" | "delivery";
  address?: string;
  notes?: string;
  /** The most the owner allows for one agent-placed order (minor units); from the agent's YAML. */
  maxAmountMinor?: number;
  idempotencyKey?: string;
  conversationId?: string;
  agentRunId?: string;
};

export type OrderSummary = {
  id: string;
  ref: string;
  status: typeof orders.$inferSelect.status;
  /** The agent run that placed it (waiting on the owner while the order is pending). */
  runId: string | null;
  fulfillment: "pickup" | "delivery";
  totalMinor: number;
  lines: { name: string; quantity: number; lineMinor: number }[];
};

async function summaryOf(order: typeof orders.$inferSelect): Promise<OrderSummary> {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  return {
    id: order.id,
    ref: orderRef(order.id),
    status: order.status,
    runId: order.agentRunId ?? null,
    fulfillment: order.fulfillment,
    totalMinor: order.totalMinor,
    lines: items.map((i) => ({ name: i.nameSnapshot, quantity: i.quantity, lineMinor: i.unitPriceMinor * i.quantity })),
  };
}

/** Always created `pending`: the owner accepts or rejects every order. */
export async function placeOrder(organization: Organization, input: PlaceOrderInput): Promise<{ ok: true; order: OrderSummary; duplicate: boolean } | Fail> {
  const customer = validateCustomer(input.customerName, input.customerPhone);
  if ("ok" in customer) return customer;

  if (input.idempotencyKey) {
    const [dup] = await db.select().from(orders).where(and(eq(orders.organizationId, organization.id), eq(orders.idempotencyKey, input.idempotencyKey))).limit(1);
    if (dup) return { ok: true, order: await summaryOf(dup), duplicate: true };
  }

  const s = settingsOf(organization);
  if (input.fulfillment === "delivery") {
    if (!s.accepts_delivery) return fail("delivery_unavailable", "This business doesn't deliver — pickup only.");
    if (!input.address || input.address.trim().length < 8) return fail("address_required", "A delivery address is needed (street, area, landmark).");
  }

  const priced = await priceOrder(organization, input.lines);
  if (!priced.ok) return priced;
  if (input.maxAmountMinor && priced.totalMinor > input.maxAmountMinor) return fail("over_limit", "That order is above what can be placed in chat. Please contact the business.");

  // Orders always wait for the owner: cap what one chat and one organization can leave waiting.
  const blocked = await pendingLimitReached(organization.id, input.conversationId);
  if (blocked) return fail("too_many_pending", blocked);

  const cust = await upsertCustomer(organization.id, customer.name, customer.phone);
  const note = [input.fulfillment === "delivery" ? `Deliver to: ${input.address!.trim().slice(0, 250)}` : null, input.notes?.trim().slice(0, 300)].filter(Boolean).join("\n") || null;

  const order = await db.transaction(async (tx) => {
    const [o] = await tx
      .insert(orders)
      .values({
        organizationId: organization.id,
        customerId: cust.id,
        status: "pending",
        fulfillment: input.fulfillment,
        totalMinor: priced.totalMinor,
        notes: note,
        conversationId: input.conversationId ?? null,
        agentRunId: input.agentRunId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      })
      .returning();
    await tx.insert(orderItems).values(priced.lines.map((l) => ({ organizationId: organization.id, orderId: o.id, itemId: l.itemId, nameSnapshot: l.name, unitPriceMinor: l.unitMinor, quantity: l.quantity })));
    await tx.insert(approvals).values({
      organizationId: organization.id,
      userId: null,
      agentRunId: input.agentRunId ?? null,
      agentName: "order_agent",
      actionType: "accept_order",
      title: `Accept order from ${customer.name}`,
      reason: `${priced.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ")} · ${(priced.totalMinor / 100).toFixed(2)} ${organization.currency} · ${input.fulfillment} · ${customer.phone}`,
      context: { orderId: o.id },
    });
    return o;
  });
  return { ok: true, order: await summaryOf(order), duplicate: false };
}

/** An order the customer can prove is theirs: reference plus the phone it was placed with. */
async function findOwnOrder(organization: Organization, ref: string, phone: string) {
  const r = ref.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  const p = normalizePhone(phone);
  if (r.length < 6 || !p) return null;
  const rows = await db
    .select({ order: orders })
    .from(orders)
    .innerJoin(organizationCustomers, eq(organizationCustomers.id, orders.customerId))
    .where(and(eq(orders.organizationId, organization.id), sql`${orders.id}::text like ${r + "%"}`, eq(organizationCustomers.phone, p)))
    .limit(2);
  return rows.length === 1 ? rows[0].order : null;
}

const NOT_FOUND = () => fail("not_found", "I couldn't find an order with that reference and phone number.");

export async function lookupOwnOrder(organization: Organization, ref: string, phone: string): Promise<{ ok: true; order: OrderSummary } | Fail> {
  const o = await findOwnOrder(organization, ref, phone);
  return o ? { ok: true, order: await summaryOf(o) } : NOT_FOUND();
}

/** Customers can cancel only while the owner hasn't accepted yet; after that they contact the organization. */
export async function cancelOwnOrder(organization: Organization, ref: string, phone: string): Promise<{ ok: true; order: OrderSummary } | Fail> {
  const o = await findOwnOrder(organization, ref, phone);
  if (!o) return NOT_FOUND();
  if (o.status === "cancelled") return { ok: true, order: await summaryOf(o) };
  if (o.status !== "pending") return fail("too_late_to_change", "The business has already accepted this order, so it can't be cancelled here. Please contact the business.");
  const [updated] = await db
    .update(orders)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(orders.id, o.id), eq(orders.organizationId, organization.id), eq(orders.status, "pending")))
    .returning();
  if (!updated) return fail("too_late_to_change", "The business has just accepted this order, so it can't be cancelled here. Please contact the business.");
  await db
    .update(approvals)
    .set({ status: "rejected", feedback: "Cancelled by the customer", decidedAt: new Date() })
    .where(and(eq(approvals.organizationId, organization.id), eq(approvals.actionType, "accept_order"), eq(approvals.status, "pending"), sql`${approvals.context}->>'orderId' = ${o.id}`));
  if (o.agentRunId)
    await db
      .update(agentRuns)
      .set({ status: "completed", finishedAt: new Date() })
      .where(and(eq(agentRuns.id, o.agentRunId), eq(agentRuns.organizationId, organization.id), eq(agentRuns.status, "waiting_for_approval")));
  return { ok: true, order: await summaryOf(updated) };
}
