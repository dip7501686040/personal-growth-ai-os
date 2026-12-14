import { z } from "zod";

/**
 * The shape of an agent definition (src/control-plane/agents/*.yml).
 * This zod schema is the source of truth; the YAML is validated against it by
 * `pnpm agents:build`, which bundles the result into registry.generated.ts.
 */

/** "30s", "10m", "24h", "7d" → seconds. Workflows' waitForEvent allows 1s–365d. */
export function parseDuration(input: string): number {
  const m = /^(\d+)\s*(s|m|h|d)$/.exec(input.trim());
  if (!m) throw new Error(`Invalid duration "${input}" (use e.g. 30s, 10m, 24h, 7d)`);
  const n = Number(m[1]);
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "s" | "m" | "h" | "d"];
  return n * unit;
}

const duration = z.string().refine(
  (v) => {
    try {
      const s = parseDuration(v);
      return s >= 1 && s <= 365 * 86400;
    } catch {
      return false;
    }
  },
  { message: "must be a duration between 1s and 365d, e.g. 10m or 24h" },
);

const id = z.string().regex(/^[a-z][a-z0-9_]*$/, "snake_case id");

export const agentDefinitionSchema = z
  .object({
    id,
    name: z.string().min(1),
    description: z.string().min(1),
    version: z.number().int().positive(),
    role: z.enum(["supervisor", "subagent"]),
    /** Which app menu hosts the agent's run + workflow pages. */
    menu: z.enum(["business"]),
    /**
     * Who the agent works for. `organization` agents are assigned to organizations (table
     * organization_agents) and shown in that organization owner's menu; only supervisors can
     * be sold.
     */
    audience: z.enum(["organization", "platform"]),
    /** Labels and URL segment for the agent's pages. */
    ui: z.object({ label: z.string().min(1), slug: z.string().regex(/^[a-z][a-z0-9-]*$/) }),
    model: z.object({
      provider: z.enum(["gemini", "openai", "anthropic"]),
      model: z.string().min(1),
      temperature: z.number().min(0).max(2).default(0),
    }),
    /** What the agent is told to do: role, rules, tone. Organization/date context is added at run time. */
    instructions: z.string().min(40),
    /**
     * Subagents run as their own graphs, called by this agent through a handoff tool.
     * `relay: direct` sends the subagent's final answer to the customer as-is (saves a model call);
     * `supervisor` lets the supervisor rewrite it.
     */
    graph: z
      .object({ subagents: z.array(id).default([]), relay: z.enum(["direct", "supervisor"]).default("direct") })
      .default({ subagents: [], relay: "direct" }),
    tools: z.array(id).default([]),
    skills: z.array(id).default([]),
    connectors: z.array(id).default([]),
    guardrails: z
      .object({
        input: z.array(id).default([]),
        /** Per-tool limits, applied by the execution plane before the tool runs. */
        tool_call: z
          .record(
            id,
            z
              .object({
                /** In the organization's minor currency units (paise/cents). */
                max_amount: z.number().positive().optional(),
                require_idempotency_key: z.boolean().optional(),
                max_calls_per_run: z.number().int().positive().optional(),
              })
              .strict(),
          )
          .default({}),
        output: z.array(id).default([]),
      })
      .default({ input: [], tool_call: {}, output: [] }),
    hitl: z
      .object({
        /** Tools that pause the run until a human approves. */
        require_approval_for: z.array(id).default([]),
        timeout: duration.default("24h"),
        on_timeout: z.enum(["reject", "escalate"]).default("reject"),
        /** Who decides: the organization's owner, or the platform admin. */
        approver: z.enum(["organization_owner", "platform_admin"]).default("organization_owner"),
      })
      .default({
        require_approval_for: [],
        timeout: "24h",
        on_timeout: "reject",
        approver: "organization_owner",
      }),
    limits: z.object({
      /** Keep well under the 1,024 steps Workflows allows per instance. */
      max_steps: z.number().int().min(1).max(1000),
      max_llm_calls: z.number().int().min(1),
      timeout: duration,
    }),
    /** Settings an organization owner may override for their own copy of the agent. */
    organization_config: z.array(id).default([]),
  })
  .strict();

export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;

/** Checks that span fields or files. Returns human-readable problems. */
export function validateRegistry(defs: readonly AgentDefinition[]): string[] {
  const problems: string[] = [];
  const byId = new Map<string, AgentDefinition>();
  for (const d of defs) {
    if (byId.has(d.id)) problems.push(`duplicate agent id "${d.id}"`);
    byId.set(d.id, d);
  }
  const referenced = new Set<string>();
  for (const d of defs) {
    for (const sub of d.graph.subagents) {
      referenced.add(sub);
      const s = byId.get(sub);
      if (!s) problems.push(`${d.id}: unknown subagent "${sub}"`);
      else if (s.role !== "subagent") problems.push(`${d.id}: "${sub}" is not a subagent`);
      else if (s.audience !== d.audience)
        problems.push(`${d.id}: subagent "${sub}" has a different audience`);
    }
    if (d.role === "subagent" && d.graph.subagents.length > 0)
      problems.push(`${d.id}: subagents can't have subagents (keep graphs one level deep)`);
    const tools = new Set(d.tools);
    for (const t of d.hitl.require_approval_for)
      if (!tools.has(t)) problems.push(`${d.id}: hitl tool "${t}" is not in tools`);
    for (const t of Object.keys(d.guardrails.tool_call))
      if (!tools.has(t)) problems.push(`${d.id}: guardrail for "${t}" which is not in tools`);
  }
  for (const d of defs)
    if (d.role === "subagent" && !referenced.has(d.id))
      problems.push(`${d.id}: subagent is not used by any supervisor`);
  return problems;
}
