import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizationAgents, organizations, type Organization } from "@/lib/db/schema";
import { getAgent } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import { settingsOf } from "@/domain/booking/settings";

export type PublicOrganization = { organization: Organization; agents: AgentDefinition[]; greeting: string };

const OFFER: Record<string, string> = {
  booking_agent: "I can answer questions and book an appointment for you.",
  order_agent: "I can show you what we have and take your order.",
};

export function greetingFor(organization: Organization, def: AgentDefinition): string {
  return settingsOf(organization).greeting?.trim() || `Hi! I'm the assistant for ${organization.name}. ${OFFER[def.id] ?? "How can I help?"}`;
}

/** The organization behind a public link, only if it is live; `agents` are the customer-facing agents it has switched on. */
export async function getPublicOrganization(slug: string): Promise<PublicOrganization | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) return null;
  const [organization] = await db.select().from(organizations).where(and(eq(organizations.slug, slug), eq(organizations.status, "active"))).limit(1);
  if (!organization) return null;
  const rows = await db.select({ agentId: organizationAgents.agentId }).from(organizationAgents).where(and(eq(organizationAgents.organizationId, organization.id), eq(organizationAgents.enabled, true)));
  const agents = rows
    .flatMap((r) => getAgent(r.agentId) ?? [])
    .filter((a) => a.audience === "organization" && a.role === "supervisor")
    .sort((a, b) => a.name.localeCompare(b.name));
  if (agents.length === 0) return null;
  return { organization, agents, greeting: greetingFor(organization, agents[0]) };
}

/** Picks the agent a customer is talking to: the one named by its URL segment, or the organization's only one. */
export function pickAgent(found: PublicOrganization, agentSlug?: string | null): AgentDefinition | null {
  if (agentSlug) return found.agents.find((a) => a.ui.slug === agentSlug) ?? null;
  return found.agents.length === 1 ? found.agents[0] : null;
}
