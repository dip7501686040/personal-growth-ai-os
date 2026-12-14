import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";

// WhatsApp automations: a registry linked to an organization's own agents and websites.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const auto = await import("../src/domain/automations/service");
  const sites = await import("../src/domain/websites/service");
  const orgs = await import("../src/domain/organizations/service");
  return { pg, db, schema, auto, sites, orgs };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const made = async (r: Promise<{ ok: boolean; value?: { id: string } }>) => {
  const res = await r;
  assert.ok(res.ok);
  return res.value!.id;
};

test("an automation starts as a planned draft and is listed for its organization only", async () => {
  const a = await c.orgs.createOrganization({ name: "WA Salon" });
  const b = await c.orgs.createOrganization({ name: "WA Cafe" });
  const id = await made(c.auto.createAutomation(a.id, { name: "Book on WhatsApp", kind: "agent" }));
  const row = await c.auto.getAutomation(id);
  assert.equal(row?.status, "draft");
  assert.equal((await c.auto.listAutomationsForOrganization(a.id)).length, 1);
  assert.equal((await c.auto.listAutomationsForOrganization(b.id)).length, 0);
  assert.equal((await c.auto.createAutomation(a.id, { name: "x", kind: "agent" })).ok, false);
});

test("an agent automation can only use an agent the organization has, and a website of its own and the same agent", async () => {
  const a = await c.orgs.createOrganization({ name: "Link Salon" });
  const other = await c.orgs.createOrganization({ name: "Link Other" });
  const id = await made(c.auto.createAutomation(a.id, { name: "Bookings", kind: "agent" }));
  const base = { name: "Bookings", kind: "agent", phone: "+91 98765 43210", description: "" };

  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, agentId: "booking_agent" })).ok, false); // not assigned yet
  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, agentId: "" })).ok, false); // agent type needs an agent

  const booking = await c.sites.assignAgent(a.id, "booking_agent");
  const order = await c.sites.assignAgent(a.id, "order_agent");
  const foreign = await c.sites.assignAgent(other.id, "booking_agent");
  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, agentId: "booking_agent", websiteId: foreign.id })).ok, false);
  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, agentId: "booking_agent", websiteId: order.id })).ok, false);
  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, agentId: "booking_agent", websiteId: booking.id })).ok, true);
  const saved = await c.auto.getAutomation(id);
  assert.equal(saved?.agentId, "booking_agent");
  assert.equal(saved?.websiteId, booking.id);

  // A task has no agent; the agent id is cleared.
  assert.equal((await c.auto.updateAutomation(id, a.id, { ...base, kind: "task", agentId: "booking_agent", websiteId: "" })).ok, true);
  assert.equal((await c.auto.getAutomation(id))?.agentId, null);
  // Another organization's id can't edit it.
  await c.auto.updateAutomation(id, other.id, { ...base, name: "Hijacked", kind: "task" });
  assert.equal((await c.auto.getAutomation(id))?.name, "Bookings");
});

test("going live needs the WhatsApp number and, for an agent automation, the agent; the number format is checked", async () => {
  const o = await c.orgs.createOrganization({ name: "Live Salon" });
  await c.sites.assignAgent(o.id, "booking_agent");
  const id = await made(c.auto.createAutomation(o.id, { name: "Bookings", kind: "agent" }));
  assert.equal((await c.auto.setAutomationStatus(id, "live")).ok, false); // no number
  assert.equal((await c.auto.updateAutomation(id, o.id, { name: "Bookings", kind: "agent", agentId: "booking_agent", phone: "call me" })).ok, false);
  await c.auto.updateAutomation(id, o.id, { name: "Bookings", kind: "agent", agentId: "booking_agent", phone: "+91 98765 43210", phoneNumberId: "109876543210" });
  assert.equal((await c.auto.setAutomationStatus(id, "live")).ok, true);
  assert.equal((await c.auto.getAutomation(id))?.status, "live");
  assert.equal((await c.auto.setAutomationStatus(id, "paused")).ok, true);
});

test("removing a website keeps the automation, just unlinked; deleting the organization removes its automations", async () => {
  const o = await c.orgs.createOrganization({ name: "Cascade Salon" });
  const site = await c.sites.assignAgent(o.id, "booking_agent");
  const id = await made(c.auto.createAutomation(o.id, { name: "Bookings", kind: "agent" }));
  await c.auto.updateAutomation(id, o.id, { name: "Bookings", kind: "agent", agentId: "booking_agent", websiteId: site.id, phone: "+911234567890" });
  await c.sites.removeWebsite(site.id);
  const row = await c.auto.getAutomation(id);
  assert.ok(row);
  assert.equal(row.websiteId, null);
  await c.orgs.deleteOrganization(o.id);
  assert.equal(await c.auto.getAutomation(id), null);
});
