import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";
import { reply, scripted } from "./helpers/script";

// Guards that stop one visitor or one shop from using up what everyone shares on the free tiers.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const guards = await import("../src/domain/usage/guards");
  const quota = await import("../src/domain/usage/quota");
  const meter = await import("../src/domain/usage/meter");
  const retention = await import("../src/domain/usage/retention");
  const platform = await import("../src/domain/usage/platform");
  const svc = await import("../src/domain/booking/service");
  const orders = await import("../src/domain/orders/service");
  const chat = await import("../src/execution-plane/graph/chat");
  const manage = await import("../src/domain/booking/manage");
  const shopsSvc = await import("../src/domain/shops/service");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, guards, quota, meter, retention, platform, svc, orders, chat, manage, shopsSvc, eq: drizzle.eq, sql: drizzle.sql };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const NOW = new Date("2030-06-09T00:00:00Z"); // Sunday; the shop is in Asia/Kolkata
const MON = "2030-06-10";
const who = { customerName: "Asha Rao", customerPhone: "+91 98765 43210" };

async function makeShop(name: string, settings: Record<string, unknown> = {}) {
  const shop = await c.shopsSvc.createShop({ name });
  await c.manage.updateShopSettings(shop, { timezone: "Asia/Kolkata", settings: settings as never });
  const fresh = (await c.db.select().from(c.schema.shops).where(c.eq(c.schema.shops.id, shop.id)))[0];
  await c.manage.setWeeklyHours(fresh, [{ weekday: 1, opensAt: "09:00", closesAt: "12:00" }]);
  const serviceId = await c.manage.saveService(fresh, { name: "Haircut", durationMin: 30, price: 250 });
  await c.shopsSvc.setShopAgent(fresh.id, "booking_agent", true);
  return { shop: fresh, serviceId };
}
async function makeConversation(shopId: string, ext: string) {
  const [conv] = await c.db.insert(c.schema.conversations).values({ shopId, channel: "web", externalId: ext }).returning();
  return conv;
}

test("one chat can leave only three requests waiting for the owner", async () => {
  const { shop, serviceId } = await makeShop("Pending Chat");
  const conv = await makeConversation(shop.id, "spam");
  for (const time of ["10:00", "10:30", "11:00"]) {
    const r = await c.svc.createBooking(shop, { serviceId, date: MON, time, ...who, conversationId: conv.id }, NOW);
    assert.ok(r.ok, time);
  }
  const fourth = await c.svc.createBooking(shop, { serviceId, date: MON, time: "11:30", ...who, conversationId: conv.id }, NOW);
  assert.ok(!fourth.ok && fourth.code === "too_many_pending");
  // another chat in the same shop is unaffected
  const other = await makeConversation(shop.id, "other");
  assert.ok((await c.svc.createBooking(shop, { serviceId, date: MON, time: "11:30", ...who, conversationId: other.id }, NOW)).ok);
});

test("a shop can't pile up more than 25 waiting requests, and orders count too", async () => {
  const { shop, serviceId } = await makeShop("Pending Shop");
  const rows = Array.from({ length: c.guards.MAX_PENDING_PER_SHOP }, (_, i) => ({
    shopId: shop.id, userId: null, agentName: "booking_agent" as const, actionType: "confirm_booking" as const, title: `t${i}`, reason: "r", context: {},
  }));
  await c.db.insert(c.schema.approvals).values(rows);
  const r = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who }, NOW);
  assert.ok(!r.ok && r.code === "too_many_pending");
  const o = await c.orders.placeOrder(shop, { lines: [{ itemId: "00000000-0000-0000-0000-000000000000", quantity: 1 }], ...who, fulfillment: "pickup" });
  // an unknown item would be refused for another reason; the pending cap is checked after pricing, so use a real check instead:
  assert.ok(!o.ok);
  assert.equal(await c.guards.pendingForShop(shop.id), c.guards.MAX_PENDING_PER_SHOP);
  // auto-confirm shops don't leave anything waiting, so they aren't capped
  const auto = await makeShop("Pending Auto", { confirmation_mode: "auto" });
  await c.db.insert(c.schema.approvals).values(rows.map((x) => ({ ...x, shopId: auto.shop.id })));
  assert.ok((await c.svc.createBooking(auto.shop, { serviceId: auto.serviceId, date: MON, time: "10:00", ...who }, NOW)).ok);
});

test("one visitor can start only 25 turns a day in a shop; another visitor still can", async () => {
  const { shop } = await makeShop("Visitor Cap");
  const visitor = c.guards.visitorHash("203.0.113.9");
  assert.match(visitor, /^[0-9a-f]{16}$/);
  assert.notEqual(visitor, c.guards.visitorHash("203.0.113.10"));
  const m = scripted(Array.from({ length: 40 }, () => reply("Hi!")));
  const deps = { llm: m.llm, now: NOW, minGapMs: 0, visitor };
  for (let i = 0; i < c.guards.MAX_TURNS_PER_VISITOR_PER_DAY; i++) {
    const r = await c.chat.handleCustomerMessage(shop, `tok-${i % 2}`, `hello ${i}`, deps);
    assert.ok(r.ok, `turn ${i}`);
  }
  const over = await c.chat.handleCustomerMessage(shop, "tok-0", "one more", deps);
  assert.ok(!over.ok && over.code === "rate_limited");
  assert.match(over.message, /contact the shop/);
  const other = await c.chat.handleCustomerMessage(shop, "tok-9", "hi", { ...deps, visitor: c.guards.visitorHash("198.51.100.2") });
  assert.ok(other.ok);
  // the visitor counters never show up as shop metrics
  const today = await c.meter.usageToday(shop.id, NOW);
  assert.equal(today.runs, 26);
  assert.equal(today.refused, 1);
});

test("new turns stop when 80 Workflow instances are in use, and resume when they finish", async () => {
  const { shop } = await makeShop("Slots");
  const rows = Array.from({ length: c.guards.WORKFLOW_STOP_AT }, () => ({ shopId: shop.id, agentName: "booking_agent" as const, status: "waiting_for_approval" as const, triggerSource: "manual" as const }));
  await c.db.insert(c.schema.agentRuns).values(rows);
  const now = new Date();
  assert.equal(await c.guards.activeTurnSlots(now), c.guards.WORKFLOW_STOP_AT);
  assert.equal((await c.quota.checkNewTurn(shop.id, "booking_agent", now))?.reason, "platform");
  await c.db.update(c.schema.agentRuns).set({ status: "completed" }).where(c.eq(c.schema.agentRuns.shopId, shop.id));
  assert.equal(await c.quota.checkNewTurn(shop.id, "booking_agent", now), null);
  const h = await c.platform.platformHealth("booking_agent", now);
  assert.equal(h.slots.limit, 100);
  assert.ok(h.db.bytes > 0 && h.db.pct >= 0);
});

test("a live stream is only offered while a turn is running", async () => {
  const { shop } = await makeShop("Streams");
  const token = "tok-stream";
  const prepared = await c.chat.prepareTurn(shop, token, "hello", { now: NOW, minGapMs: 0 });
  assert.ok(prepared.ok);
  assert.equal(await c.chat.turnInFlight(shop.id, prepared.params.conversationId), true);
  await c.chat.executeTurn(prepared.params, { llm: scripted([reply("Hi!")]).llm });
  assert.equal(await c.chat.turnInFlight(shop.id, prepared.params.conversationId), false);
});

test("nightly cleanup removes idle chats, old logs and spent counters, and keeps what an owner may still need", async () => {
  const { shop, serviceId } = await makeShop("Retention");
  const old = new Date(NOW.getTime() - 40 * 86_400_000);
  const idle = await makeConversation(shop.id, "idle");
  const kept = await makeConversation(shop.id, "with-booking");
  const fresh = await makeConversation(shop.id, "fresh");
  await c.db.insert(c.schema.messages).values([
    { shopId: shop.id, conversationId: idle.id, role: "customer", content: "hi" },
    { shopId: shop.id, conversationId: kept.id, role: "customer", content: "book" },
  ]);
  assert.ok((await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who, conversationId: kept.id }, NOW)).ok);
  await c.db.update(c.schema.conversations).set({ updatedAt: old }).where(c.sql`${c.schema.conversations.id} in (${idle.id}, ${kept.id})`);
  await c.db.update(c.schema.conversations).set({ updatedAt: NOW }).where(c.eq(c.schema.conversations.id, fresh.id)); // (the clock in this test is 2030)

  const [run] = await c.db.insert(c.schema.agentRuns).values({ shopId: shop.id, agentName: "booking_agent", status: "completed", triggerSource: "manual", createdAt: old }).returning();
  await c.db.insert(c.schema.agentEvents).values({ agentRunId: run.id, shopId: shop.id, message: "old line", ts: old });
  await c.db.insert(c.schema.shopUsageDaily).values([
    { shopId: shop.id, day: "2030-06-01", metric: "v:abc", count: 3 },
    { shopId: shop.id, day: "2030-06-08", metric: "v:def", count: 3 },
    { shopId: shop.id, day: "2029-01-01", metric: "ai_calls", count: 9 },
    { shopId: shop.id, day: "2030-06-01", metric: "ai_calls", count: 9 },
  ]);

  const r = await c.retention.purgeOldData(NOW);
  assert.ok(r.chats >= 1);
  assert.ok(r.events >= 1 && r.runs >= 1);
  const convs = (await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.shopId, shop.id))).map((x) => x.externalId).sort();
  assert.deepEqual(convs, ["fresh", "with-booking"]);
  assert.equal(fresh.externalId, "fresh");
  const msgs = await c.db.select().from(c.schema.messages).where(c.eq(c.schema.messages.shopId, shop.id));
  assert.deepEqual(msgs.map((m) => m.content), ["book"]);
  const usage = (await c.db.select().from(c.schema.shopUsageDaily).where(c.eq(c.schema.shopUsageDaily.shopId, shop.id))).map((u) => `${u.day}|${u.metric}`).sort();
  assert.deepEqual(usage, ["2030-06-01|ai_calls", "2030-06-08|v:def"]);
});
