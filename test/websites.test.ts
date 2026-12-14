import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";

// Websites: assigning an agent creates a draft; only a live website is public and has a customer chat.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const sites = await import("../src/domain/websites/service");
  const config = await import("../src/domain/websites/config");
  const pub = await import("../src/domain/organizations/public");
  const siteData = await import("../src/domain/websites/site-data");
  const chat = await import("../src/execution-plane/graph/chat");
  const orgs = await import("../src/domain/organizations/service");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, sites, config, pub, siteData, chat, orgs, eq: drizzle.eq, sql: drizzle.sql };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const fresh = async (id: string) => (await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, id)))[0];

test("assigning an agent creates a draft website, once; unknown agents are refused", async () => {
  const o = await c.orgs.createOrganization({ name: "Site Salon" });
  const a = await c.sites.assignAgent(o.id, "booking_agent");
  const b = await c.sites.assignAgent(o.id, "booking_agent");
  assert.equal(a.status, "draft");
  assert.equal(a.id, b.id);
  await assert.rejects(c.sites.assignAgent(o.id, "no_such_agent"));
  assert.equal((await c.sites.listWebsitesForOrganization(o.id)).length, 1);
});

test("a draft or paused website is not public and has no customer chat; a live one has both", async () => {
  const o = await c.orgs.createOrganization({ name: "Gate Salon" });
  const site = await c.sites.assignAgent(o.id, "booking_agent");
  assert.equal(await c.pub.getPublicOrganization(o.slug), null);
  assert.equal(await c.sites.isWebsiteLive(o.id, "booking_agent"), false);
  const turn = await c.chat.prepareTurn(await fresh(o.id), "token-1234567890abcdef", "hello", { agentId: "booking_agent" });
  assert.equal(turn.ok, false);

  await c.sites.setWebsiteStatus(site.id, "live");
  const live = await c.pub.getPublicOrganization(o.slug);
  assert.equal(live?.sites.length, 1);
  assert.equal(await c.sites.isWebsiteLive(o.id, "booking_agent"), true);

  await c.sites.setWebsiteStatus(site.id, "paused");
  assert.equal(await c.pub.getPublicOrganization(o.slug), null);
  assert.equal(await c.sites.isWebsiteLive(o.id, "booking_agent"), false);
});

test("owners keep a paused agent hidden; the admin can still open it", async () => {
  const o = await c.orgs.createOrganization({ name: "Pause Salon" });
  await c.orgs.setOrganizationAgent(o.id, "booking_agent", false);
  assert.equal((await c.orgs.listOrganizationAgentDefs(o.id)).length, 0);
  assert.equal((await c.orgs.listOrganizationAgentDefs(o.id, { includePaused: true })).length, 1);
  assert.equal(await c.orgs.getOrganizationAgent(o.id, "booking"), null);
  assert.ok(await c.orgs.getOrganizationAgent(o.id, "booking", { admin: true }));
});

test("one organization can have both agents' websites, removed independently", async () => {
  const o = await c.orgs.createOrganization({ name: "Both Cafe" });
  await c.orgs.setOrganizationAgent(o.id, "booking_agent", true);
  await c.orgs.setOrganizationAgent(o.id, "order_agent", true);
  assert.equal((await c.pub.getPublicOrganization(o.slug))?.sites.length, 2);
  const [first] = await c.sites.listWebsitesForOrganization(o.id);
  await c.sites.removeWebsite(first.id);
  assert.equal((await c.sites.listWebsitesForOrganization(o.id)).length, 1);
});

test("website config falls back to defaults for missing or invalid values, and the form rejects a bad email", () => {
  const d = c.config.parseWebsiteConfig({});
  assert.deepEqual([d.template, d.theme, d.font, d.siteName], ["classic", "indigo", "sans", ""]);
  assert.equal(c.config.parseWebsiteConfig({ theme: "neon" }).theme, "indigo");
  assert.equal(c.config.parseWebsiteConfig({ template: "minimal", theme: "rose" }).theme, "rose");
  assert.equal(c.config.websiteConfigFormSchema.safeParse({ email: "not-an-email" }).success, false);
  assert.equal(c.config.websiteConfigFormSchema.safeParse({ email: "", phone: "123" }).success, true);
  assert.ok(c.config.copyFor("order_agent").tagline.includes("Order"));
});

test("site data comes from the organization's own services and menu", async () => {
  const o = await c.orgs.createOrganization({ name: "Data Salon" });
  await c.db.execute(c.sql`insert into organization_services (organization_id, name, duration_min, price_minor) values (${o.id}, 'Haircut', 30, 25000)`);
  await c.db.execute(c.sql`insert into catalog_items (organization_id, name, category, price_minor) values (${o.id}, 'Samosa', 'Snacks', 1500)`);
  const org = await fresh(o.id);
  const booking = await c.siteData.loadSiteData(org, "booking_agent");
  assert.equal(booking.kind === "booking" && booking.services[0].name, "Haircut");
  const order = await c.siteData.loadSiteData(org, "order_agent");
  assert.equal(order.kind === "order" && order.categories[0].items[0].name, "Samosa");
});
