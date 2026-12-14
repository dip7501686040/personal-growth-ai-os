import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations, type Organization } from "@/lib/db/schema";
import type { AgentDefinition } from "@/control-plane/schema";
import { settingsOf } from "@/domain/booking/settings";
import { listWebsitesForOrganization, type WebsiteRow } from "@/domain/websites/service";

export type PublicOrganization = { organization: Organization; /** Live websites only. */ sites: WebsiteRow[]; agents: AgentDefinition[]; greeting: string };

const OFFER: Record<string, string> = {
  booking_agent: "I can answer questions and book an appointment for you.",
  order_agent: "I can show you what we have and take your order.",
};

export function greetingFor(organization: Organization, def: AgentDefinition): string {
  return settingsOf(organization).greeting?.trim() || `Hi! I'm the assistant for ${organization.name}. ${OFFER[def.id] ?? "How can I help?"}`;
}

/** The organization behind a public link, only if it is active; `sites`/`agents` are its customer-facing agents whose website is live. */
export async function getPublicOrganization(slug: string): Promise<PublicOrganization | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) return null;
  const [organization] = await db.select().from(organizations).where(and(eq(organizations.slug, slug), eq(organizations.status, "active"))).limit(1);
  if (!organization) return null;
  const sites = (await listWebsitesForOrganization(organization.id))
    .filter((w) => w.status === "live" && w.agent.audience === "organization" && w.agent.role === "supervisor")
    .sort((a, b) => a.agent.name.localeCompare(b.agent.name));
  if (sites.length === 0) return null;
  const agents = sites.map((w) => w.agent);
  return { organization, sites, agents, greeting: greetingFor(organization, agents[0]) };
}

/** Picks the agent a customer is talking to: the one named by its URL segment, or the organization's only one. */
export function pickAgent(found: PublicOrganization, agentSlug?: string | null): AgentDefinition | null {
  if (agentSlug) return found.agents.find((a) => a.ui.slug === agentSlug) ?? null;
  return found.agents.length === 1 ? found.agents[0] : null;
}
