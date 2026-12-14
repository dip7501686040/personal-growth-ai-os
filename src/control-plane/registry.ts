import { AGENT_DEFINITIONS } from "./agents/registry.generated";
import type { AgentDefinition } from "./schema";

/** Agent definitions bundled at build time (see scripts/build-agents.ts). */

export function listAgents(): readonly AgentDefinition[] {
  return AGENT_DEFINITIONS;
}

export function getAgent(id: string): AgentDefinition | undefined {
  return AGENT_DEFINITIONS.find((a) => a.id === id);
}

/** The agents that can be assigned to an organization: organization-audience supervisors. */
export function listSellableAgents(): AgentDefinition[] {
  return AGENT_DEFINITIONS.filter((a) => a.audience === "organization" && a.role === "supervisor");
}

export function subagentsOf(id: string): AgentDefinition[] {
  const a = getAgent(id);
  if (!a) return [];
  return a.graph.subagents.flatMap((s) => {
    const d = getAgent(s);
    return d ? [d] : [];
  });
}

/** Finds a sellable agent by its URL segment (ui.slug), e.g. "booking". */
export function getSellableAgentBySlug(slug: string): AgentDefinition | undefined {
  return listSellableAgents().find((a) => a.ui.slug === slug);
}
