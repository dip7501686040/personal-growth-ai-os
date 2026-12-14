import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations, websites, type Organization, type Website } from "@/lib/db/schema";
import { getSellableAgentBySlug, listSellableAgents } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import type { WebsiteConfig } from "./config";

/**
 * Websites: one per (organization, agent). Having a row means the agent is assigned to the organization;
 * `status` decides who sees it:
 *   draft   the admin is customising it; not public, the customer chat is off
 *   live    public at /o/<slug>/<agent>, the customer chat is on
 *   paused  switched off (public page and chat stop); the owner keeps their data
 * Like the rest of the organization domain, these functions trust the ids their caller already authorised.
 */

export type WebsiteStatus = Website["status"];
export type WebsiteRow = Website & { organization: Pick<Organization, "id" | "slug" | "name">; agent: AgentDefinition };

const sellable = () => new Map(listSellableAgents().map((a) => [a.id, a]));

/** Joins organization + agent definition; rows whose agent is no longer sellable are dropped. */
async function withContext(rows: Website[]): Promise<WebsiteRow[]> {
  if (rows.length === 0) return [];
  const orgs = await db
    .select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
    .from(organizations)
    .where(inArray(organizations.id, [...new Set(rows.map((r) => r.organizationId))]));
  const byId = new Map(orgs.map((o) => [o.id, o]));
  const agents = sellable();
  return rows.flatMap((r) => {
    const organization = byId.get(r.organizationId);
    const agent = agents.get(r.agentId);
    return organization && agent ? [{ ...r, organization, agent }] : [];
  });
}

export async function listWebsites(): Promise<WebsiteRow[]> {
  const rows = await db.select().from(websites).orderBy(websites.createdAt);
  return (await withContext(rows)).sort((a, b) => a.organization.name.localeCompare(b.organization.name) || a.agent.name.localeCompare(b.agent.name));
}

export async function listWebsitesForOrganization(organizationId: string): Promise<WebsiteRow[]> {
  const rows = await db.select().from(websites).where(eq(websites.organizationId, organizationId)).orderBy(websites.createdAt);
  return withContext(rows);
}

export async function getWebsite(id: string): Promise<WebsiteRow | null> {
  const [row] = await db.select().from(websites).where(eq(websites.id, id)).limit(1);
  return row ? ((await withContext([row]))[0] ?? null) : null;
}

/** The website for an organization's agent URL segment ("booking"), whatever its status. */
export async function getWebsiteBySlug(organizationId: string, agentSlug: string): Promise<WebsiteRow | null> {
  const def = getSellableAgentBySlug(agentSlug);
  if (!def) return null;
  const [row] = await db.select().from(websites).where(and(eq(websites.organizationId, organizationId), eq(websites.agentId, def.id))).limit(1);
  return row ? ((await withContext([row]))[0] ?? null) : null;
}

/** Assigns an agent to an organization by creating its website as a draft. Already assigned: returns the existing one. */
export async function assignAgent(organizationId: string, agentId: string): Promise<Website> {
  if (!sellable().has(agentId)) throw new Error(`"${agentId}" is not a sellable agent`);
  const [created] = await db.insert(websites).values({ organizationId, agentId }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(websites).where(and(eq(websites.organizationId, organizationId), eq(websites.agentId, agentId))).limit(1);
  return existing;
}

export async function setWebsiteStatus(id: string, status: WebsiteStatus) {
  await db.update(websites).set({ status, updatedAt: new Date() }).where(eq(websites.id, id));
}

export async function updateWebsiteConfig(id: string, config: WebsiteConfig) {
  await db.update(websites).set({ config, updatedAt: new Date() }).where(eq(websites.id, id));
}

/** Unassigns the agent. The owner's bookings/orders/chats stay; only the site and its chat go. */
export async function removeWebsite(id: string) {
  await db.delete(websites).where(eq(websites.id, id));
}

/**
 * Compatibility switch used by tests and scripts: on = live, off = paused. Creates the website if needed.
 * (The admin screens use assignAgent + setWebsiteStatus, so a new assignment starts as a draft.)
 */
export async function setOrganizationAgent(organizationId: string, agentId: string, enabled: boolean) {
  const site = await assignAgent(organizationId, agentId);
  await setWebsiteStatus(site.id, enabled ? "live" : "paused");
}

/** An organization's agents the owner can use: assigned and not paused. Draft sites are included so the owner can see what is coming. */
export async function listOrganizationAgentDefs(organizationId: string, opts: { includePaused?: boolean } = {}): Promise<AgentDefinition[]> {
  const rows = await listWebsitesForOrganization(organizationId);
  return rows.filter((r) => opts.includePaused || r.status !== "paused").map((r) => r.agent);
}

/** The agent for a URL segment, if assigned (and not paused unless `admin`). */
export async function getOrganizationAgent(organizationId: string, slug: string, opts: { admin?: boolean } = {}): Promise<AgentDefinition | null> {
  const site = await getWebsiteBySlug(organizationId, slug);
  if (!site || (site.status === "paused" && !opts.admin)) return null;
  return site.agent;
}

/** True when this agent's customer chat may run for the organization: its website is live. */
export async function isWebsiteLive(organizationId: string, agentId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: websites.id })
    .from(websites)
    .where(and(eq(websites.organizationId, organizationId), eq(websites.agentId, agentId), eq(websites.status, "live")))
    .limit(1);
  return !!row;
}
