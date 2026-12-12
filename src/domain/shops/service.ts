import { and, count, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  agentEvents,
  agentRuns,
  bookings,
  orderItems,
  orders,
  shopAgents,
  shopCustomers,
  shopInvites,
  shopMembers,
  shopServices,
  shops,
  type Shop,
} from "@/lib/db/schema";
import { getAgent, getSellableAgentBySlug, listSellableAgents } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import { slugify } from "@/lib/slug";

/**
 * Every function here takes a `shopId` that the caller got from
 * requireShopAccess()/requireAdmin() — never from a request body — and filters
 * by it. Nothing here looks at who is signed in.
 */

/** A shop's enabled, sellable agents (definitions from the control plane). */
export async function listShopAgentDefs(shopId: string, opts: { includeDisabled?: boolean } = {}): Promise<AgentDefinition[]> {
  const rows = await db
    .select()
    .from(shopAgents)
    .where(
      opts.includeDisabled
        ? eq(shopAgents.shopId, shopId)
        : and(eq(shopAgents.shopId, shopId), eq(shopAgents.enabled, true)),
    );
  const sellable = new Map(listSellableAgents().map((a) => [a.id, a]));
  return rows.flatMap((r) => {
    const d = sellable.get(r.agentId);
    return d ? [d] : [];
  });
}

/** The agent for a URL slug, only if this shop has it enabled. */
export async function getShopAgent(shopId: string, slug: string, opts: { admin?: boolean } = {}): Promise<AgentDefinition | null> {
  const def = getSellableAgentBySlug(slug);
  if (!def) return null;
  const [row] = await db
    .select()
    .from(shopAgents)
    .where(and(eq(shopAgents.shopId, shopId), eq(shopAgents.agentId, def.id)))
    .limit(1);
  if (!row) return null;
  if (!row.enabled && !opts.admin) return null;
  return def;
}

export async function getShopOverview(shopId: string) {
  const [[b], [o], [r]] = await Promise.all([
    db.select({ n: count() }).from(bookings).where(eq(bookings.shopId, shopId)),
    db.select({ n: count() }).from(orders).where(eq(orders.shopId, shopId)),
    db.select({ n: count() }).from(agentRuns).where(eq(agentRuns.shopId, shopId)),
  ]);
  return { bookings: b.n, orders: o.n, runs: r.n };
}

export async function listShopRuns(shopId: string, agentId: string, limit = 50) {
  // Agent run rows use the supervisor's id as agent_name (booking_agent / order_agent).
  return db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.shopId, shopId), eq(agentRuns.agentName, agentId as "booking_agent")))
    .orderBy(desc(agentRuns.createdAt))
    .limit(limit);
}

export async function getShopRun(shopId: string, runId: string) {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.shopId, shopId), eq(agentRuns.id, runId)))
    .limit(1);
  if (!run) return null;
  const events = await db
    .select()
    .from(agentEvents)
    .where(and(eq(agentEvents.shopId, shopId), eq(agentEvents.agentRunId, runId)))
    .orderBy(agentEvents.ts);
  return { run, events };
}

export async function listShopBookings(shopId: string, limit = 50) {
  return db
    .select({
      id: bookings.id,
      startsAt: bookings.startsAt,
      status: bookings.status,
      service: shopServices.name,
      customer: shopCustomers.name,
      phone: shopCustomers.phone,
    })
    .from(bookings)
    .innerJoin(shopServices, eq(shopServices.id, bookings.serviceId))
    .innerJoin(shopCustomers, eq(shopCustomers.id, bookings.customerId))
    .where(eq(bookings.shopId, shopId))
    .orderBy(desc(bookings.startsAt))
    .limit(limit);
}

export async function listShopOrders(shopId: string, limit = 50) {
  const rows = await db
    .select({
      id: orders.id,
      createdAt: orders.createdAt,
      status: orders.status,
      fulfillment: orders.fulfillment,
      totalMinor: orders.totalMinor,
      customer: shopCustomers.name,
      phone: shopCustomers.phone,
      notes: orders.notes,
      items: sql<string>`coalesce((select string_agg(${orderItems.quantity}::text || ' × ' || ${orderItems.nameSnapshot}, ', ' order by ${orderItems.nameSnapshot}) from ${orderItems} where ${orderItems.orderId} = ${orders.id}), '')`,
    })
    .from(orders)
    .innerJoin(shopCustomers, eq(shopCustomers.id, orders.customerId))
    .where(eq(orders.shopId, shopId))
    .orderBy(desc(orders.createdAt))
    .limit(limit);
  return rows;
}

/* ───────────────────────── platform admin ───────────────────────── */

export type ShopSummary = Shop & { agents: string[]; members: number; invites: number };

export async function listAllShops(): Promise<ShopSummary[]> {
  const [all, agentRows, memberRows, inviteRows] = await Promise.all([
    db.select().from(shops).orderBy(shops.name),
    db.select().from(shopAgents).where(eq(shopAgents.enabled, true)),
    db.select({ shopId: shopMembers.shopId, n: count() }).from(shopMembers).groupBy(shopMembers.shopId),
    db.select({ shopId: shopInvites.shopId, n: count() }).from(shopInvites).groupBy(shopInvites.shopId),
  ]);
  return all.map((s) => ({
    ...s,
    agents: agentRows.filter((a) => a.shopId === s.id).map((a) => getAgent(a.agentId)?.name ?? a.agentId),
    members: memberRows.find((m) => m.shopId === s.id)?.n ?? 0,
    invites: inviteRows.find((m) => m.shopId === s.id)?.n ?? 0,
  }));
}

export async function getShopAdminDetail(shopId: string) {
  const [agents, invites, members] = await Promise.all([
    db.select().from(shopAgents).where(eq(shopAgents.shopId, shopId)),
    db.select().from(shopInvites).where(eq(shopInvites.shopId, shopId)).orderBy(shopInvites.createdAt),
    db.execute(
      sql`select m.id, m.role, u.email from shop_members m left join auth.users u on u.id = m.user_id where m.shop_id = ${shopId} order by m.created_at`,
    ) as unknown as Promise<{ id: string; role: string; email: string | null }[]>,
  ]);
  return { agents, invites, members };
}

/** Creates a shop with a default resource ("Main") so bookings always have somewhere to go. */
export async function createShop(input: { name: string; slug?: string; ownerEmail?: string }) {
  const base = slugify(input.slug?.trim() || input.name);
  // Find a free slug: raju-salon, raju-salon-2, …
  let slug = base;
  for (let i = 2; i < 50; i++) {
    const [taken] = await db.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug)).limit(1);
    if (!taken) break;
    slug = `${base}-${i}`;
  }
  const [shop] = await db.insert(shops).values({ name: input.name.trim(), slug }).returning();
  await db.execute(sql`insert into shop_resources (shop_id, name) values (${shop.id}, 'Main')`);
  if (input.ownerEmail) await inviteMember(shop.id, input.ownerEmail, "owner");
  return shop;
}

export async function inviteMember(shopId: string, email: string, role: "owner" | "staff") {
  await db
    .insert(shopInvites)
    .values({ shopId, email: email.trim().toLowerCase(), role })
    .onConflictDoNothing();
}

export async function revokeInvite(shopId: string, inviteId: string) {
  await db.delete(shopInvites).where(and(eq(shopInvites.shopId, shopId), eq(shopInvites.id, inviteId)));
}

export async function removeMember(shopId: string, memberId: string) {
  await db.delete(shopMembers).where(and(eq(shopMembers.shopId, shopId), eq(shopMembers.id, memberId)));
}

/** Assigns or toggles a sellable agent for a shop. Unknown / non-sellable ids are rejected. */
export async function setShopAgent(shopId: string, agentId: string, enabled: boolean) {
  if (!listSellableAgents().some((a) => a.id === agentId)) throw new Error(`"${agentId}" is not a sellable agent`);
  await db
    .insert(shopAgents)
    .values({ shopId, agentId, enabled })
    .onConflictDoUpdate({ target: [shopAgents.shopId, shopAgents.agentId], set: { enabled } });
}

export async function setShopStatus(shopId: string, status: "active" | "suspended") {
  await db.update(shops).set({ status, updatedAt: new Date() }).where(eq(shops.id, shopId));
}


