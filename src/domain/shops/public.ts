import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shopAgents, shops, type Shop } from "@/lib/db/schema";
import { getAgent } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import { settingsOf } from "@/domain/booking/settings";

export type PublicShop = { shop: Shop; agents: AgentDefinition[]; greeting: string };

const OFFER: Record<string, string> = {
  booking_agent: "I can answer questions and book an appointment for you.",
  order_agent: "I can show you what we have and take your order.",
};

export function greetingFor(shop: Shop, def: AgentDefinition): string {
  return settingsOf(shop).greeting?.trim() || `Hi! I'm the assistant for ${shop.name}. ${OFFER[def.id] ?? "How can I help?"}`;
}

/** The shop behind a public link, only if it is live; `agents` are the customer-facing agents it has switched on. */
export async function getPublicShop(slug: string): Promise<PublicShop | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) return null;
  const [shop] = await db.select().from(shops).where(and(eq(shops.slug, slug), eq(shops.status, "active"))).limit(1);
  if (!shop) return null;
  const rows = await db.select({ agentId: shopAgents.agentId }).from(shopAgents).where(and(eq(shopAgents.shopId, shop.id), eq(shopAgents.enabled, true)));
  const agents = rows
    .flatMap((r) => getAgent(r.agentId) ?? [])
    .filter((a) => a.audience === "shop" && a.role === "supervisor")
    .sort((a, b) => a.name.localeCompare(b.name));
  if (agents.length === 0) return null;
  return { shop, agents, greeting: greetingFor(shop, agents[0]) };
}

/** Picks the agent a customer is talking to: the one named by its URL segment, or the shop's only one. */
export function pickAgent(found: PublicShop, agentSlug?: string | null): AgentDefinition | null {
  if (agentSlug) return found.agents.find((a) => a.ui.slug === agentSlug) ?? null;
  return found.agents.length === 1 ? found.agents[0] : null;
}
