import type { ZodType } from "zod";
import type { Organization } from "@/lib/db/schema";

/**
 * What a tool may know. The organization, conversation and run come from the server —
 * a model can't pick another organization by writing an id into its arguments.
 */
export type ToolContext = {
  organization: Organization;
  conversationId: string;
  runId: string;
  now: Date;
  /** Stable per (conversation, tool, arguments): a retried call can't double-write. */
  idempotencyKey: string;
  /** The agent whose graph is calling (an organization can have both agents). */
  agentId: string;
  /** This tool's limits from the agent's YAML (guardrails.tool_call). */
  limits?: { max_amount?: number };
};

export type ToolOutcome = {
  ok: boolean;
  /** Compact JSON the model reads back. */
  data: Record<string, unknown>;
  /** Set when a write succeeded, so the output guardrail can check the reply's claims. */
  effect?: "booking_created" | "booking_rescheduled" | "booking_cancelled" | "booking_status" | "order_placed" | "order_cancelled" | "order_status";
  /** The write is waiting for the organization owner to approve it. */
  needsApproval?: boolean;
};

export interface ToolDef<A = unknown> {
  name: string;
  /** One line shown to the model. */
  description: string;
  /** Argument names with types, shown to the model. */
  argsHelp: string;
  schema: ZodType<A>;
  run(ctx: ToolContext, args: A): Promise<ToolOutcome>;
}
