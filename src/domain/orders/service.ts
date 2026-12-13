import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRuns, approvals, catalogItems, orderItems, orders, shopCustomers, type Shop } from "@/lib/db/schema";
import { settingsOf } from "@/domain/booking/settings";
import { pendingLimitReached } from "@/domain/usage/guards";
import { fail, normalizePhone, upsertCustomer, validateCustomer, type Fail } from "@/domain/booking/service";

/**
 * Order logic for one shop. Prices always come from the catalog row in the database —
 * never from the model or the customer — and the total is computed here.
 */

export const orderRef = (id: string) => id.slice(0, 8).toUpperCase();

export const MAX_LINES = 15;
export const MAX_QTY = 50;

export type OrderLineInput = { itemId: string; quantity: number };
export type PricedLine = { itemId: string; name: string; unitMinor: number; quantity: number; lineMinor: number };
export type Priced = { lines: PricedLine[]; totalMinor: number };

export async function listCatalog(shopId: string) {
  return db
    .select()
    .from(catalogItems)
    .where(and(eq(catalogItems.shopId, shopId), eq(catalogItems.available, true)))
    .orderBy(catalogItems.category, catalogItems.name);
}

/** Looks the items up in this shop's catalog and totals them. */
export async function priceOrder(shop: Shop, input: OrderLineInput[]): Promise<({ ok: true } & Priced) | Fail> {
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
  const rows = await db.select().from(catalogItems).where(and(eq(catalogItems.shopId, shop.id), inArray(catalogItems.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const lines: PricedLine[] = [];
  for (const [id, q] of qty) {
    const item = byId.get(id);
    if (!item) return fail("unknown_item", "An item id doesn't exist in this shop's catalog. Call list_catalog for the real ids.");
    if (!item.available) return fail("item_unavailable", `${item.name} isn't available right now.`);
    if (q > MAX_QTY) return fail("invalid_quantity", `At most ${MAX_QTY} of one item.`);
    lines.push({ itemId: id, name: item.name, unitMinor: item.priceMinor, quantity: q, lineMinor: item.priceMinor * q });
  }
  const totalMinor = lines.reduce((n, l) => n + l.lineMinor, 0);
  const min = Math.round(settingsOf(shop).minimum_order_amount * 100);
  if (totalMinor < min) return fail("below_minimum", `The minimum order is ${(min / 100).toFixed(2)} ${shop.currency}.`);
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
export async function placeOrder(shop: Shop, input: PlaceOrderInput): Promise<{ ok: true; order: OrderSummary; duplicate: boolean } | Fail> {
  const customer = validateCustomer(input.customerName, input.customerPhone);
  if ("ok" in customer) return customer;

  if (input.idempotencyKey) {
    const [dup] = await db.select().from(orders).where(and(eq(orders.shopId, shop.id), eq(orders.idempotencyKey, input.idempotencyKey))).limit(1);
    if (dup) return { ok: true, order: await summaryOf(dup), duplicate: true };
  }

  const s = settingsOf(shop);
  if (input.fulfillment === "delivery") {
    if (!s.accepts_delivery) return fail("delivery_unavailable", "This shop doesn't deliver — pickup only.");
    if (!input.address || input.address.trim().length < 8) return fail("address_required", "A delivery address is needed (street, area, landmark).");
  }

  const priced = await priceOrder(shop, input.lines);
  if (!priced.ok) return priced;
  if (input.maxAmountMinor && priced.totalMinor > input.maxAmountMinor) return fail("over_limit", "That order is above what can be placed in chat. Please contact the shop.");

  // Orders always wait for the owner: cap what one chat and one shop can leave waiting.
  const blocked = await pendingLimitReached(shop.id, input.conversationId);
  if (blocked) return fail("too_many_pending", blocked);

  const cust = await upsertCustomer(shop.id, customer.name, customer.phone);
  const note = [input.fulfillment === "delivery" ? `Deliver to: ${input.address!.trim().slice(0, 250)}` : null, input.notes?.trim().slice(0, 300)].filter(Boolean).join("\n") || null;

  const order = await db.transaction(async (tx) => {
    const [o] = await tx
      .insert(orders)
      .values({
        shopId: shop.id,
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
    await tx.insert(orderItems).values(priced.lines.map((l) => ({ shopId: shop.id, orderId: o.id, itemId: l.itemId, nameSnapshot: l.name, unitPriceMinor: l.unitMinor, quantity: l.quantity })));
    await tx.insert(approvals).values({
      shopId: shop.id,
      userId: null,
      agentRunId: input.agentRunId ?? null,
      agentName: "order_agent",
      actionType: "accept_order",
      title: `Accept order from ${customer.name}`,
      reason: `${priced.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ")} · ${(priced.totalMinor / 100).toFixed(2)} ${shop.currency} · ${input.fulfillment} · ${customer.phone}`,
      context: { orderId: o.id },
    });
    return o;
  });
  return { ok: true, order: await summaryOf(order), duplicate: false };
}

/** An order the customer can prove is theirs: reference plus the phone it was placed with. */
async function findOwnOrder(shop: Shop, ref: string, phone: string) {
  const r = ref.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  const p = normalizePhone(phone);
  if (r.length < 6 || !p) return null;
  const rows = await db
    .select({ order: orders })
    .from(orders)
    .innerJoin(shopCustomers, eq(shopCustomers.id, orders.customerId))
    .where(and(eq(orders.shopId, shop.id), sql`${orders.id}::text like ${r + "%"}`, eq(shopCustomers.phone, p)))
    .limit(2);
  return rows.length === 1 ? rows[0].order : null;
}

const NOT_FOUND = () => fail("not_found", "I couldn't find an order with that reference and phone number.");

export async function lookupOwnOrder(shop: Shop, ref: string, phone: string): Promise<{ ok: true; order: OrderSummary } | Fail> {
  const o = await findOwnOrder(shop, ref, phone);
  return o ? { ok: true, order: await summaryOf(o) } : NOT_FOUND();
}

/** Customers can cancel only while the owner hasn't accepted yet; after that they contact the shop. */
export async function cancelOwnOrder(shop: Shop, ref: string, phone: string): Promise<{ ok: true; order: OrderSummary } | Fail> {
  const o = await findOwnOrder(shop, ref, phone);
  if (!o) return NOT_FOUND();
  if (o.status === "cancelled") return { ok: true, order: await summaryOf(o) };
  if (o.status !== "pending") return fail("too_late_to_change", "The shop has already accepted this order, so it can't be cancelled here. Please contact the shop.");
  const [updated] = await db
    .update(orders)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(orders.id, o.id), eq(orders.shopId, shop.id), eq(orders.status, "pending")))
    .returning();
  if (!updated) return fail("too_late_to_change", "The shop has just accepted this order, so it can't be cancelled here. Please contact the shop.");
  await db
    .update(approvals)
    .set({ status: "rejected", feedback: "Cancelled by the customer", decidedAt: new Date() })
    .where(and(eq(approvals.shopId, shop.id), eq(approvals.actionType, "accept_order"), eq(approvals.status, "pending"), sql`${approvals.context}->>'orderId' = ${o.id}`));
  if (o.agentRunId)
    await db
      .update(agentRuns)
      .set({ status: "completed", finishedAt: new Date() })
      .where(and(eq(agentRuns.id, o.agentRunId), eq(agentRuns.shopId, shop.id), eq(agentRuns.status, "waiting_for_approval")));
  return { ok: true, order: await summaryOf(updated) };
}
