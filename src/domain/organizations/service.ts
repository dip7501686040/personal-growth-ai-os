import { and, count, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  agentEvents,
  agentRuns,
  bookings,
  orderItems,
  orders,
  websites,
  organizationCustomers,
  organizationInvites,
  organizationMembers,
  organizationServices,
  organizations,
  type Organization,
} from "@/lib/db/schema";
import { getAgent } from "@/control-plane/registry";
import { slugify } from "@/lib/slug";

/**
 * Every function here takes a `organizationId` that the caller got from
 * requireOrganizationAccess()/requireAdmin() — never from a request body — and filters
 * by it. Nothing here looks at who is signed in.
 */

// Agent assignment lives with the websites (src/domain/websites); re-exported so existing callers keep one import.
export { getOrganizationAgent, listOrganizationAgentDefs, setOrganizationAgent } from "@/domain/websites/service";

export async function getOrganizationOverview(organizationId: string) {
  const [[b], [o], [r]] = await Promise.all([
    db.select({ n: count() }).from(bookings).where(eq(bookings.organizationId, organizationId)),
    db.select({ n: count() }).from(orders).where(eq(orders.organizationId, organizationId)),
    db.select({ n: count() }).from(agentRuns).where(eq(agentRuns.organizationId, organizationId)),
  ]);
  return { bookings: b.n, orders: o.n, runs: r.n };
}

export async function listOrganizationRuns(organizationId: string, agentId: string, limit = 50) {
  // Agent run rows use the supervisor's id as agent_name (booking_agent / order_agent).
  return db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.organizationId, organizationId), eq(agentRuns.agentName, agentId as "booking_agent")))
    .orderBy(desc(agentRuns.createdAt))
    .limit(limit);
}

export async function getOrganizationRun(organizationId: string, runId: string) {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.organizationId, organizationId), eq(agentRuns.id, runId)))
    .limit(1);
  if (!run) return null;
  const events = await db
    .select()
    .from(agentEvents)
    .where(and(eq(agentEvents.organizationId, organizationId), eq(agentEvents.agentRunId, runId)))
    .orderBy(agentEvents.ts);
  return { run, events };
}

export async function listOrganizationBookings(organizationId: string, limit = 50) {
  return db
    .select({
      id: bookings.id,
      startsAt: bookings.startsAt,
      status: bookings.status,
      service: organizationServices.name,
      customer: organizationCustomers.name,
      phone: organizationCustomers.phone,
    })
    .from(bookings)
    .innerJoin(organizationServices, eq(organizationServices.id, bookings.serviceId))
    .innerJoin(organizationCustomers, eq(organizationCustomers.id, bookings.customerId))
    .where(eq(bookings.organizationId, organizationId))
    .orderBy(desc(bookings.startsAt))
    .limit(limit);
}

export async function listOrganizationOrders(organizationId: string, limit = 50) {
  const rows = await db
    .select({
      id: orders.id,
      createdAt: orders.createdAt,
      status: orders.status,
      fulfillment: orders.fulfillment,
      totalMinor: orders.totalMinor,
      customer: organizationCustomers.name,
      phone: organizationCustomers.phone,
      notes: orders.notes,
      items: sql<string>`coalesce((select string_agg(${orderItems.quantity}::text || ' × ' || ${orderItems.nameSnapshot}, ', ' order by ${orderItems.nameSnapshot}) from ${orderItems} where ${orderItems.orderId} = ${orders.id}), '')`,
    })
    .from(orders)
    .innerJoin(organizationCustomers, eq(organizationCustomers.id, orders.customerId))
    .where(eq(orders.organizationId, organizationId))
    .orderBy(desc(orders.createdAt))
    .limit(limit);
  return rows;
}

/* ───────────────────────── platform admin ───────────────────────── */

export type OrganizationSummary = Organization & { agents: string[]; members: number; invites: number };

export async function listAllOrganizations(): Promise<OrganizationSummary[]> {
  const [all, agentRows, memberRows, inviteRows] = await Promise.all([
    db.select().from(organizations).orderBy(organizations.name),
    db.select().from(websites).where(ne(websites.status, "paused")),
    db.select({ organizationId: organizationMembers.organizationId, n: count() }).from(organizationMembers).groupBy(organizationMembers.organizationId),
    db.select({ organizationId: organizationInvites.organizationId, n: count() }).from(organizationInvites).groupBy(organizationInvites.organizationId),
  ]);
  return all.map((s) => ({
    ...s,
    agents: agentRows.filter((a) => a.organizationId === s.id).map((a) => getAgent(a.agentId)?.name ?? a.agentId),
    members: memberRows.find((m) => m.organizationId === s.id)?.n ?? 0,
    invites: inviteRows.find((m) => m.organizationId === s.id)?.n ?? 0,
  }));
}

export async function getOrganizationAdminDetail(organizationId: string) {
  const [invites, members] = await Promise.all([
    db.select().from(organizationInvites).where(eq(organizationInvites.organizationId, organizationId)).orderBy(organizationInvites.createdAt),
    db.execute(
      sql`select m.id, m.role, u.email from organization_members m left join auth.users u on u.id = m.user_id where m.organization_id = ${organizationId} order by m.created_at`,
    ) as unknown as Promise<{ id: string; role: string; email: string | null }[]>,
  ]);
  return { invites, members };
}

/** Creates an organization with a default resource ("Main") so bookings always have somewhere to go. */
export async function createOrganization(input: { name: string; slug?: string; ownerEmail?: string }) {
  const base = slugify(input.slug?.trim() || input.name);
  // Find a free slug: raju-salon, raju-salon-2, …
  let slug = base;
  for (let i = 2; i < 50; i++) {
    const [taken] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, slug)).limit(1);
    if (!taken) break;
    slug = `${base}-${i}`;
  }
  const [organization] = await db.insert(organizations).values({ name: input.name.trim(), slug }).returning();
  await db.execute(sql`insert into organization_resources (organization_id, name) values (${organization.id}, 'Main')`);
  if (input.ownerEmail) await inviteMember(organization.id, input.ownerEmail, "owner");
  return organization;
}

export async function inviteMember(organizationId: string, email: string, role: "owner" | "staff") {
  await db
    .insert(organizationInvites)
    .values({ organizationId, email: email.trim().toLowerCase(), role })
    .onConflictDoNothing();
}

export async function revokeInvite(organizationId: string, inviteId: string) {
  await db.delete(organizationInvites).where(and(eq(organizationInvites.organizationId, organizationId), eq(organizationInvites.id, inviteId)));
}

export async function removeMember(organizationId: string, memberId: string) {
  await db.delete(organizationMembers).where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.id, memberId)));
}

export async function setOrganizationStatus(organizationId: string, status: "active" | "suspended") {
  await db.update(organizations).set({ status, updatedAt: new Date() }).where(eq(organizations.id, organizationId));
}



/** Renames an organization. The link name (slug) is fixed at creation: customers' links and embeds rely on it. */
export async function renameOrganization(organizationId: string, name: string) {
  await db.update(organizations).set({ name: name.trim(), updatedAt: new Date() }).where(eq(organizations.id, organizationId));
}

/** What deleting an organization will remove, shown before the admin confirms. */
export async function getOrganizationDeletionSummary(organizationId: string) {
  const [row] = (await db.execute(sql`
    select
      (select count(*) from organization_members where organization_id = ${organizationId})::int as members,
      (select count(*) from organization_invites where organization_id = ${organizationId})::int as invites,
      (select count(*) from bookings where organization_id = ${organizationId})::int as bookings,
      (select count(*) from orders where organization_id = ${organizationId})::int as orders,
      (select count(*) from conversations where organization_id = ${organizationId})::int as conversations,
      (select count(*) from organization_customers where organization_id = ${organizationId})::int as customers
  `)) as unknown as { members: number; invites: number; bookings: number; orders: number; conversations: number; customers: number }[];
  return row;
}

/**
 * Deletes an organization and everything of its own (members, services, bookings, orders, chats, runs, usage:
 * all `on delete cascade`). The model-usage ledger keeps its rows with the organization cleared, so the
 * platform's cost history survives.
 */
export async function deleteOrganization(organizationId: string) {
  await db.delete(organizations).where(eq(organizations.id, organizationId));
}
