import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";

type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const chat = await import("../src/execution-plane/graph/chat");
  const runner = await import("../src/execution-plane/graph/runner");
  const orders = await import("../src/domain/orders/service");
  const omanage = await import("../src/domain/orders/manage");
  const manage = await import("../src/domain/booking/manage");
  const shopsSvc = await import("../src/domain/shops/service");
  const pub = await import("../src/domain/shops/public");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, chat, runner, orders, omanage, manage, shopsSvc, pub, eq: drizzle.eq };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const NOW = new Date("2030-06-09T08:00:00Z");

async function makeShop(name: string, settings: Record<string, unknown> = {}) {
  const shop = await c.shopsSvc.createShop({ name });
  await c.manage.updateShopSettings(shop, { settings: settings as never });
  const fresh = (await c.db.select().from(c.schema.shops).where(c.eq(c.schema.shops.id, shop.id)))[0];
  const croissant = await c.omanage.saveCatalogItem(fresh, { name: "Croissant", category: "Bakery", price: 2.5 });
  const loaf = await c.omanage.saveCatalogItem(fresh, { name: "Sourdough loaf", category: "Bakery", price: 6 });
  await c.shopsSvc.setShopAgent(fresh.id, "order_agent", true);
  return { shop: fresh, croissant, loaf };
}
const who = { customerName: "Asha Rao", customerPhone: "+91 98765 43210" };
const ordersOf = (shopId: string) => c.db.select().from(c.schema.orders).where(c.eq(c.schema.orders.shopId, shopId));

test("prices come from the catalog, never from the caller", async () => {
  const { shop, croissant, loaf } = await makeShop("Price Bakery");
  const r = await c.orders.priceOrder(shop, [{ itemId: croissant, quantity: 4 }, { itemId: loaf, quantity: 1 }, { itemId: croissant, quantity: 2 }]);
  assert.ok(r.ok);
  assert.equal(r.totalMinor, 6 * 250 + 600);
  assert.equal(r.lines.length, 2); // the repeated item merged into one line
  for (const bad of [0, -1, 1.5, 51]) {
    const q = await c.orders.priceOrder(shop, [{ itemId: croissant, quantity: bad }]);
    assert.ok(!q.ok && q.code === "invalid_quantity", `quantity ${bad}`);
  }
  assert.ok(!(await c.orders.priceOrder(shop, [])).ok);
});

test("another shop's item, an unknown id and an unavailable item are all refused", async () => {
  const a = await makeShop("Bakery A");
  const b = await makeShop("Bakery B");
  const cross = await c.orders.priceOrder(a.shop, [{ itemId: b.croissant, quantity: 1 }]);
  assert.ok(!cross.ok && cross.code === "unknown_item");
  const junk = await c.orders.priceOrder(a.shop, [{ itemId: "not-a-uuid", quantity: 1 }]);
  assert.ok(!junk.ok && junk.code === "unknown_item");
  await c.omanage.setItemAvailable(a.shop, a.loaf, false);
  const off = await c.orders.priceOrder(a.shop, [{ itemId: a.loaf, quantity: 1 }]);
  assert.ok(!off.ok && off.code === "item_unavailable");
  // Another shop can't toggle this shop's item either.
  await c.omanage.setItemAvailable(b.shop, a.croissant, false);
  assert.ok((await c.orders.priceOrder(a.shop, [{ itemId: a.croissant, quantity: 1 }])).ok);
});

test("minimum order, pickup-only and the amount limit", async () => {
  const { shop, croissant } = await makeShop("Rules Bakery", { minimum_order_amount: 10 });
  const small = await c.orders.placeOrder(shop, { lines: [{ itemId: croissant, quantity: 1 }], fulfillment: "pickup", ...who });
  assert.ok(!small.ok && small.code === "below_minimum");
  const del = await c.orders.placeOrder(shop, { lines: [{ itemId: croissant, quantity: 10 }], fulfillment: "delivery", address: "12 MG Road, Indiranagar", ...who });
  assert.ok(!del.ok && del.code === "delivery_unavailable");
  const big = await c.orders.placeOrder(shop, { lines: [{ itemId: croissant, quantity: 10 }], fulfillment: "pickup", maxAmountMinor: 1000, ...who });
  assert.ok(!big.ok && big.code === "over_limit");
  assert.equal((await ordersOf(shop.id)).length, 0);
});

test("a placed order is pending with an approval; delivery needs an address; retries don't duplicate", async () => {
  const { shop, croissant, loaf } = await makeShop("Place Bakery", { accepts_delivery: true });
  const lines = [{ itemId: croissant, quantity: 2 }, { itemId: loaf, quantity: 1 }];
  const noAddr = await c.orders.placeOrder(shop, { lines, fulfillment: "delivery", ...who });
  assert.ok(!noAddr.ok && noAddr.code === "address_required");

  const r = await c.orders.placeOrder(shop, { lines, fulfillment: "delivery", address: "12 MG Road, Indiranagar", idempotencyKey: "k1", ...who });
  assert.ok(r.ok);
  assert.equal(r.order.status, "pending");
  assert.equal(r.order.totalMinor, 1100);
  const again = await c.orders.placeOrder(shop, { lines, fulfillment: "delivery", address: "12 MG Road, Indiranagar", idempotencyKey: "k1", ...who });
  assert.ok(again.ok && again.duplicate && again.order.id === r.order.id);
  assert.equal((await ordersOf(shop.id)).length, 1);
  const approvals = await c.db.select().from(c.schema.approvals).where(c.eq(c.schema.approvals.shopId, shop.id));
  assert.ok(approvals.length === 1 && approvals[0].actionType === "accept_order" && approvals[0].status === "pending");
  const [row] = await ordersOf(shop.id);
  assert.match(row.notes ?? "", /Deliver to: 12 MG Road/);

  // A later price change doesn't rewrite the order.
  await c.omanage.saveCatalogItem(shop, { name: "Croissant", price: 9 }, croissant);
  assert.equal((await c.orders.lookupOwnOrder(shop, r.order.ref, "9876543210")).ok, false); // phone must match exactly as stored (+91…)
  const found = await c.orders.lookupOwnOrder(shop, r.order.ref, "+91 98765 43210");
  assert.ok(found.ok && found.order.totalMinor === 1100);
});

test("customers cancel only while pending; the owner's flow posts to the chat", async () => {
  const { shop, croissant } = await makeShop("Flow Bakery");
  const mk = async (key: string) => {
    const r = await c.orders.placeOrder(shop, { lines: [{ itemId: croissant, quantity: 1 }], fulfillment: "pickup", idempotencyKey: key, ...who });
    assert.ok(r.ok);
    return r.order;
  };
  const o1 = await mk("a");
  const bad = await c.orders.cancelOwnOrder(shop, o1.ref, "+919999999999");
  assert.ok(!bad.ok && bad.code === "not_found");
  assert.ok((await c.orders.cancelOwnOrder(shop, o1.ref, who.customerPhone)).ok);
  const approval = await c.db.select().from(c.schema.approvals).where(c.eq(c.schema.approvals.shopId, shop.id));
  assert.ok(approval.every((a) => a.status !== "pending"));

  const o2 = await mk("b");
  assert.ok((await c.omanage.decideOrder(shop, o2.id, "accept")).ok);
  const late = await c.orders.cancelOwnOrder(shop, o2.ref, who.customerPhone);
  assert.ok(!late.ok && late.code === "too_late_to_change");
  assert.ok(!(await c.omanage.decideOrder(shop, o2.id, "reject")).ok); // accepted → can't reject
  assert.ok((await c.omanage.decideOrder(shop, o2.id, "ready")).ok);
  assert.ok((await c.omanage.decideOrder(shop, o2.id, "complete")).ok);
  assert.ok(!(await c.omanage.decideOrder(shop, o2.id, "cancel")).ok);

  const other = await makeShop("Other Bakery");
  assert.ok(!(await c.omanage.decideOrder(other.shop, o2.id, "cancel")).ok, "another shop's owner can't touch it");
});

type Action = { kind: "tool" | "reply"; tool: string; args_json: string; message: string };
const tool = (name: string, args: unknown): Action => ({ kind: "tool", tool: name, args_json: JSON.stringify(args), message: "" });
const reply = (message: string): Action => ({ kind: "reply", tool: "", args_json: "{}", message });
function scripted(actions: Action[]) {
  const asked: { agent: string; prompt: string }[] = [];
  const llm = async (req: { agent: { id: string }; prompt: string }) => {
    asked.push({ agent: req.agent.id, prompt: req.prompt });
    const n = actions.shift();
    if (!n) throw new Error("script ran out");
    return n;
  };
  return { llm: llm as never, asked };
}
const deps = (llm: never) => ({ llm, now: NOW, minGapMs: 0, agentId: "order_agent" as const });

test("an order chat: handoff, price, place, pending run, owner accepts and the customer is told", async () => {
  const { shop, croissant } = await makeShop("Chat Bakery");
  const m = scripted([
    tool("handoff", { agent: "order_taker", task: "2 croissants, pickup, Asha 9876543210" }),
    tool("price_order", { items: [{ item_id: croissant, quantity: 2 }] }),
    tool("place_order", { items: [{ item_id: croissant, quantity: 2 }], customer_name: "Asha Rao", customer_phone: "9876543210", fulfillment: "pickup" }),
    reply("Thanks Asha! Your order is sent and waiting for the shop to accept."),
  ]);
  const r = await c.chat.handleCustomerMessage(shop, "tok", "2 croissants for pickup please, Asha 9876543210", deps(m.llm));
  assert.ok(r.ok);
  assert.equal(r.status, "waiting_for_approval");
  assert.deepEqual(m.asked.map((a) => a.agent), ["order_agent", "order_taker", "order_taker", "order_taker"]);
  const [o] = await ordersOf(shop.id);
  assert.equal(o.status, "pending");
  assert.equal(o.agentRunId, r.runId);
  assert.equal(o.totalMinor, 500);

  const [run] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.id, r.runId));
  assert.equal(run.agentName, "order_agent");
  assert.equal(run.shopId, shop.id);

  assert.ok((await c.omanage.decideOrder(shop, o.id, "accept")).ok);
  const [done] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.id, r.runId));
  assert.equal(done.status, "completed");
  const convo = await c.chat.listConversation(shop, "tok", undefined, "order_agent");
  assert.deepEqual(convo.map((x) => x.role), ["customer", "agent", "owner"]);
  // The booking agent's chat for the same browser is a separate conversation.
  assert.deepEqual(await c.chat.listConversation(shop, "tok"), []);
});

test("the model can't claim an order was placed or accepted when it wasn't", async () => {
  const { shop } = await makeShop("Liar Bakery");
  for (const lie of ["I've placed your order!", "Your order is confirmed!"]) {
    const m = scripted([reply(lie), reply("Happy to help — what would you like?")]);
    const r = await c.chat.handleCustomerMessage(shop, `tok-${lie.length}`, "hi", deps(m.llm));
    assert.ok(r.ok);
    assert.match(r.reply, /what would you like/, lie);
    assert.equal(m.asked.length, 2, lie);
  }
  assert.equal((await ordersOf(shop.id)).length, 0);
});

test("the shop can't be tricked into the other agent, or into one it hasn't enabled", async () => {
  const { shop } = await makeShop("Only Orders");
  const none = scripted([]);
  const r = await c.chat.handleCustomerMessage(shop, "tok", "book me", { llm: none.llm, now: NOW, minGapMs: 0, agentId: "booking_agent" });
  assert.ok(!r.ok && r.code === "unavailable");
});

test("public link: one agent opens directly, two need a choice", async () => {
  const { shop } = await makeShop("Both Shop");
  const one = await c.pub.getPublicShop(shop.slug);
  assert.ok(one && one.agents.length === 1);
  assert.equal(c.pub.pickAgent(one, undefined)?.id, "order_agent");
  assert.equal(c.pub.pickAgent(one, "orders")?.id, "order_agent");
  assert.equal(c.pub.pickAgent(one, "booking"), null);
  await c.shopsSvc.setShopAgent(shop.id, "booking_agent", true);
  const two = await c.pub.getPublicShop(shop.slug);
  assert.ok(two && two.agents.length === 2);
  assert.equal(c.pub.pickAgent(two, undefined), null);
  assert.equal(c.pub.pickAgent(two, "booking")?.id, "booking_agent");
});
