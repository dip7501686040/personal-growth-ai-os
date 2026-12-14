import { z } from "zod";
import { cancelOwnOrder, listCatalog, lookupOwnOrder, placeOrder, priceOrder, MAX_LINES, MAX_QTY, type OrderSummary } from "@/domain/orders/service";
import { notifyOwnerDecision } from "@/execution-plane/graph/dispatch";
import type { ToolDef, ToolOutcome } from "./types";

const text = (max: number) => z.string().trim().min(1).max(max);
const lines = z
  .array(z.object({ item_id: text(60), quantity: z.number().int().min(1).max(MAX_QTY) }).strict())
  .min(1)
  .max(MAX_LINES);

const fmt = (minor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);

function failure(r: { code: string; message: string }): ToolOutcome {
  return { ok: false, data: { error: r.code, message: r.message } };
}

const orderData = (o: OrderSummary, currency: string) => ({
  reference: o.ref,
  status: o.status,
  fulfillment: o.fulfillment,
  items: o.lines.map((l) => `${l.quantity} × ${l.name} = ${fmt(l.lineMinor, currency)}`),
  total: fmt(o.totalMinor, currency),
});

export const listCatalogTool: ToolDef<Record<string, never>> = {
  name: "list_catalog",
  description: "The items that can be ordered right now, with ids, categories and prices.",
  argsHelp: "{}",
  schema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  async run({ organization }) {
    const rows = await listCatalog(organization.id);
    return {
      ok: true,
      data: {
        items: rows.slice(0, 80).map((r) => ({ item_id: r.id, name: r.name, category: r.category, description: r.description, price: fmt(r.priceMinor, organization.currency) })),
        ...(rows.length === 0 ? { note: "The catalogue is empty." } : {}),
      },
    };
  },
};

const priceArgs = z.object({ items: lines }).strict();
export const priceOrderTool: ToolDef<z.infer<typeof priceArgs>> = {
  name: "price_order",
  description: "Prices a list of items from the real catalogue. Use it before asking the customer to confirm.",
  argsHelp: '{"items": [{"item_id": string, "quantity": number}]}',
  schema: priceArgs,
  async run({ organization }, a) {
    const r = await priceOrder(organization, a.items.map((i) => ({ itemId: i.item_id, quantity: i.quantity })));
    if (!r.ok) return failure(r);
    return { ok: true, data: { items: r.lines.map((l) => `${l.quantity} × ${l.name} = ${fmt(l.lineMinor, organization.currency)}`), total: fmt(r.totalMinor, organization.currency) } };
  },
};

const placeArgs = z
  .object({
    items: lines,
    customer_name: text(80),
    customer_phone: text(24),
    fulfillment: z.enum(["pickup", "delivery"]),
    address: z.string().trim().max(250).optional(),
    notes: z.string().trim().max(300).optional(),
  })
  .strict();
export const placeOrderTool: ToolDef<z.infer<typeof placeArgs>> = {
  name: "place_order",
  description: "Sends the order to the business owner. Only call after the customer has confirmed items, total, name, phone and pickup/delivery.",
  argsHelp: '{"items": [{"item_id": string, "quantity": number}], "customer_name": string, "customer_phone": string, "fulfillment": "pickup"|"delivery", "address"?: string (delivery only), "notes"?: string}',
  schema: placeArgs,
  async run(ctx, a) {
    const r = await placeOrder(ctx.organization, {
      lines: a.items.map((i) => ({ itemId: i.item_id, quantity: i.quantity })),
      customerName: a.customer_name,
      customerPhone: a.customer_phone,
      fulfillment: a.fulfillment,
      address: a.address,
      notes: a.notes,
      maxAmountMinor: ctx.limits?.max_amount,
      idempotencyKey: ctx.idempotencyKey,
      conversationId: ctx.conversationId,
      agentRunId: ctx.runId,
    });
    if (!r.ok) return failure(r);
    return {
      ok: true,
      effect: "order_placed",
      needsApproval: true,
      data: { ...orderData(r.order, ctx.organization.currency), waiting_for: "the business to accept the order", already_existed: r.duplicate || undefined },
    };
  },
};

const refArgs = z.object({ reference: text(16), phone: text(24) }).strict();
export const lookupOrderTool: ToolDef<z.infer<typeof refArgs>> = {
  name: "lookup_order",
  description: "Status of an order. Needs its reference code and the phone number it was placed with.",
  argsHelp: '{"reference": string, "phone": string}',
  schema: refArgs,
  async run({ organization }, a) {
    const r = await lookupOwnOrder(organization, a.reference, a.phone);
    if (!r.ok) return failure(r);
    return { ok: true, effect: "order_status", needsApproval: r.order.status === "pending", data: orderData(r.order, organization.currency) };
  },
};

export const cancelOrderTool: ToolDef<z.infer<typeof refArgs>> = {
  name: "cancel_order",
  description: "Cancels an order that the business hasn't accepted yet. Needs its reference code and phone number.",
  argsHelp: '{"reference": string, "phone": string}',
  schema: refArgs,
  async run({ organization }, a) {
    const r = await cancelOwnOrder(organization, a.reference, a.phone);
    if (!r.ok) return failure(r);
    // The run that placed it was waiting on the owner; it no longer needs to.
    await notifyOwnerDecision(r.order.runId);
    return { ok: true, effect: "order_cancelled", data: orderData(r.order, organization.currency) };
  },
};
