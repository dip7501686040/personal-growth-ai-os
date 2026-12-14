import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";

// Renaming and deleting an organization (Business → Organizations).
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const svc = await import("../src/domain/organizations/service");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, svc, eq: drizzle.eq, sql: drizzle.sql };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const row = async (id: string) => (await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, id)))[0];

test("renaming changes the name and keeps the link name", async () => {
  const o = await c.svc.createOrganization({ name: "Old Name" });
  await c.svc.renameOrganization(o.id, "  New Name ");
  const after = await row(o.id);
  assert.equal(after.name, "New Name");
  assert.equal(after.slug, o.slug);
});

test("deleting removes the organization and everything of its own, and leaves other organizations alone", async () => {
  const gone = await c.svc.createOrganization({ name: "Gone Salon", ownerEmail: "owner@example.com" });
  const kept = await c.svc.createOrganization({ name: "Kept Salon" });
  await c.svc.setOrganizationAgent(gone.id, "booking_agent", true);
  const before = await c.svc.getOrganizationDeletionSummary(gone.id);
  assert.equal(before.invites, 1);
  await c.svc.deleteOrganization(gone.id);
  assert.equal(await row(gone.id), undefined);
  assert.ok(await row(kept.id));
  const leftovers = (await c.db.execute(c.sql`select count(*)::int as n from organization_agents where organization_id = ${gone.id}`)) as unknown as { n: number }[] | { rows: { n: number }[] };
  const n = Array.isArray(leftovers) ? leftovers[0].n : leftovers.rows[0].n;
  assert.equal(n, 0);
});
