import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";

// Real service code against an in-memory Postgres with every migration applied.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;

async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const svc = await import("../src/domain/booking/service");
  const manage = await import("../src/domain/booking/manage");
  const shopsSvc = await import("../src/domain/shops/service");
  return { pg, db, schema, svc, manage, shopsSvc };
}

const NOW = new Date("2030-06-09T00:00:00Z"); // a Sunday; the shop is in Asia/Kolkata (+05:30)
const MON = "2030-06-10";

before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

async function makeShop(name: string, settings: Record<string, unknown> = {}) {
  const shop = await c.shopsSvc.createShop({ name });
  await c.manage.updateShopSettings(shop, { timezone: "Asia/Kolkata", settings: settings as never });
  const fresh = (await c.db.select().from(c.schema.shops).where((await import("drizzle-orm")).eq(c.schema.shops.id, shop.id)))[0];
  await c.manage.setWeeklyHours(fresh, [{ weekday: 1, opensAt: "09:00", closesAt: "12:00" }]);
  const serviceId = await c.manage.saveService(fresh, { name: "Haircut", durationMin: 30, price: 250 });
  return { shop: fresh, serviceId };
}

const who = { customerName: "Asha Rao", customerPhone: "+91 98765 43210" };

test("a booking is created pending, with an approval for the owner", async () => {
  const { shop, serviceId } = await makeShop("Raju Salon");
  const r = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who }, NOW);
  assert.ok(r.ok);
  assert.equal(r.booking.status, "pending");
  assert.equal(r.needsApproval, true);
  assert.equal(r.booking.time, "10:00");
  const pending = await c.db.select().from(c.schema.approvals);
  assert.ok(pending.some((a) => a.shopId === shop.id && a.status === "pending" && a.actionType === "confirm_booking"));
});

test("auto-confirm mode books straight to confirmed", async () => {
  const { shop, serviceId } = await makeShop("Auto Salon", { confirmation_mode: "auto" });
  const r = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who }, NOW);
  assert.ok(r.ok && r.booking.status === "confirmed" && !r.needsApproval);
});

test("the same slot can't be booked twice — and the database enforces it even if the check races", async () => {
  const { shop, serviceId } = await makeShop("Busy Salon");
  assert.ok((await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who }, NOW)).ok);
  const second = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", customerName: "Ben", customerPhone: "9123456789" }, NOW);
  assert.ok(!second.ok && second.code === "slot_unavailable");
  assert.ok(second.alternatives && second.alternatives.length > 0);
  assert.ok(!second.alternatives.some((s) => s.date === MON && s.time === "10:00"));

  // Bypass the application check entirely and insert an overlapping row: the constraint must refuse it.
  const [b] = await c.db.select().from(c.schema.bookings).where((await import("drizzle-orm")).eq(c.schema.bookings.shopId, shop.id));
  await assert.rejects(
    c.db.insert(c.schema.bookings).values({ ...b, id: undefined as never, idempotencyKey: null, startsAt: new Date(b.startsAt.getTime() + 600_000), endsAt: new Date(b.endsAt.getTime() + 600_000) }),
    (e: { code?: string; cause?: { code?: string } }) => (e.cause?.code ?? e.code) === "23P01", // exclusion_violation
  );
});

test("two simultaneous requests for one slot: exactly one wins", async () => {
  const { shop, serviceId } = await makeShop("Race Salon");
  const [a, b] = await Promise.all([
    c.svc.createBooking(shop, { serviceId, date: MON, time: "11:00", customerName: "Ann", customerPhone: "9111111111" }, NOW),
    c.svc.createBooking(shop, { serviceId, date: MON, time: "11:00", customerName: "Bob", customerPhone: "9222222222" }, NOW),
  ]);
  assert.equal([a, b].filter((x) => x.ok).length, 1);
  assert.equal([a, b].filter((x) => !x.ok && x.code === "slot_unavailable").length, 1);
});

test("retrying with the same idempotency key returns the same booking", async () => {
  const { shop, serviceId } = await makeShop("Retry Salon");
  const input = { serviceId, date: MON, time: "09:30", ...who, idempotencyKey: "conv1:create:abc" };
  const a = await c.svc.createBooking(shop, input, NOW);
  const b = await c.svc.createBooking(shop, input, NOW);
  assert.ok(a.ok && b.ok && b.duplicate && a.booking.id === b.booking.id);
});

test("times outside opening hours, in the past, or too soon are refused", async () => {
  const { shop, serviceId } = await makeShop("Hours Salon");
  const closed = await c.svc.createBooking(shop, { serviceId, date: "2030-06-11", time: "10:00", ...who }, NOW); // Tuesday
  assert.ok(!closed.ok && closed.code === "slot_unavailable");
  const soon = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who }, new Date("2030-06-10T04:00:00Z")); // 09:30 local, 30 min before
  assert.ok(!soon.ok && soon.code === "too_soon");
  const bad = await c.svc.createBooking(shop, { serviceId, date: "2030-02-31", time: "10:00", ...who }, NOW);
  assert.ok(!bad.ok && bad.code === "invalid_time");
  const badPhone = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", customerName: "X Y", customerPhone: "12" }, NOW);
  assert.ok(!badPhone.ok && badPhone.code === "invalid_customer");
});

test("shops are isolated: another shop's service id is unknown", async () => {
  const a = await makeShop("Shop A");
  const b = await makeShop("Shop B");
  const r = await c.svc.createBooking(b.shop, { serviceId: a.serviceId, date: MON, time: "10:00", ...who }, NOW);
  assert.ok(!r.ok && r.code === "unknown_service");
  const av = await c.svc.getAvailability(b.shop, a.serviceId, MON, 1, NOW);
  assert.ok(!av.ok);
});

test("a customer needs the reference AND the phone to cancel; the cancellation window is enforced", async () => {
  const { shop, serviceId } = await makeShop("Cancel Salon");
  const r = await c.svc.createBooking(shop, { serviceId, date: MON, time: "11:00", ...who }, NOW);
  assert.ok(r.ok);
  const ref = r.booking.ref;
  assert.ok(!(await c.svc.cancelOwnBooking(shop, ref, "9000000000", NOW)).ok, "wrong phone");
  assert.ok(!(await c.svc.cancelOwnBooking(shop, "ABCDEF12", who.customerPhone, NOW)).ok, "wrong ref");
  // inside the 2h window (booking is 11:00 local = 05:30Z; "now" is 05:00Z)
  const late = await c.svc.cancelOwnBooking(shop, ref, who.customerPhone, new Date("2030-06-10T05:00:00Z"));
  assert.ok(!late.ok && late.code === "too_late_to_change");
  const ok = await c.svc.cancelOwnBooking(shop, ref, "+919876543210", NOW);
  assert.ok(ok.ok && ok.booking.status === "cancelled");
  // the slot is free again
  assert.ok((await c.svc.createBooking(shop, { serviceId, date: MON, time: "11:00", customerName: "Cy", customerPhone: "9333333333" }, NOW)).ok);
});

test("rescheduling moves the booking, frees the old slot, and can't land on a taken one", async () => {
  const { shop, serviceId } = await makeShop("Move Salon", { confirmation_mode: "auto" });
  const a = await c.svc.createBooking(shop, { serviceId, date: MON, time: "09:00", ...who }, NOW);
  const other = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", customerName: "Dee", customerPhone: "9444444444" }, NOW);
  assert.ok(a.ok && other.ok);
  const clash = await c.svc.rescheduleOwnBooking(shop, a.booking.ref, who.customerPhone, MON, "10:00", NOW);
  assert.ok(!clash.ok && clash.code === "slot_unavailable");
  const moved = await c.svc.rescheduleOwnBooking(shop, a.booking.ref, who.customerPhone, MON, "10:30", NOW);
  assert.ok(moved.ok && moved.booking.time === "10:30");
  const av = await c.svc.getAvailability(shop, serviceId, MON, 1, NOW);
  assert.ok(av.ok && av.slots.some((s) => s.time === "09:00") && !av.slots.some((s) => s.time === "10:30"));
});

test("the owner approves or rejects; the customer's chat gets a message", async () => {
  const { shop, serviceId } = await makeShop("Owner Salon");
  const conv = (await c.db.insert(c.schema.conversations).values({ shopId: shop.id, externalId: "tok", channel: "web" }).returning())[0];
  const r = await c.svc.createBooking(shop, { serviceId, date: MON, time: "10:00", ...who, conversationId: conv.id }, NOW);
  assert.ok(r.ok);
  assert.deepEqual(await c.manage.decideBooking(shop, r.booking.id, "approve"), { ok: true, runId: null });
  assert.equal((await c.svc.getBookingForShop(shop.id, r.booking.id))!.status, "confirmed");
  const msgs = await c.db.select().from(c.schema.messages);
  assert.ok(msgs.some((m) => m.conversationId === conv.id && m.role === "owner" && /confirmed/.test(m.content)));
  assert.equal((await c.manage.decideBooking(shop, r.booking.id, "approve")).ok, false, "can't approve twice");
  assert.deepEqual(await c.manage.decideBooking(shop, r.booking.id, "complete"), { ok: true, runId: null });
});

test("an owner can't act on another shop's booking", async () => {
  const a = await makeShop("Iso A");
  const b = await makeShop("Iso B");
  const r = await c.svc.createBooking(a.shop, { serviceId: a.serviceId, date: MON, time: "10:00", ...who }, NOW);
  assert.ok(r.ok);
  const out = await c.manage.decideBooking(b.shop, r.booking.id, "approve");
  assert.equal(out.ok, false);
  assert.equal((await c.svc.getBookingForShop(a.shop.id, r.booking.id))!.status, "pending");
});

test("opening hours reject overlapping periods and inverted times", async () => {
  const { shop } = await makeShop("Validate Salon");
  await assert.rejects(c.manage.setWeeklyHours(shop, [{ weekday: 1, opensAt: "09:00", closesAt: "13:00" }, { weekday: 1, opensAt: "12:00", closesAt: "15:00" }]), /overlap/);
  await assert.rejects(c.manage.setWeeklyHours(shop, [{ weekday: 2, opensAt: "18:00", closesAt: "09:00" }]), /before closing/);
});
