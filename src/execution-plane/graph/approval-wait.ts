import { and, eq } from "drizzle-orm";
import { getAgent } from "@/control-plane/registry";
import { parseDuration, type AgentDefinition } from "@/control-plane/schema";
import { decideBooking } from "@/domain/booking/manage";
import { decideOrder } from "@/domain/orders/manage";
import { db } from "@/lib/db";
import { agentEvents, agentRuns, approvals, organizations } from "@/lib/db/schema";
import { OWNER_DECISION_EVENT, type TurnParams } from "./dispatch";
import type { StepFn } from "./runner";

/**
 * Human-in-the-loop for a run that left something waiting on the organization owner (a pending booking or order).
 * In a Workflow this is `waitForEvent` — the instance sleeps for free until the owner acts or the YAML
 * `hitl.timeout` passes, then applies `hitl.on_timeout`.
 */

export { OWNER_DECISION_EVENT, notifyOwnerDecision } from "./dispatch";

export interface DurableWait {
  do: StepFn;
  /** Resolves when an event of `type` arrives; rejects when `timeoutMs` passes first. */
  waitForEvent(name: string, opts: { type: string; timeoutMs: number }): Promise<unknown>;
}

/** The hitl settings of the first agent in the graph that asks for approval. */
export function approvalPolicyOf(supervisor: AgentDefinition): { timeoutMs: number; onTimeout: "reject" | "escalate" } {
  const graph = [supervisor, ...supervisor.graph.subagents.flatMap((id) => getAgent(id) ?? [])];
  const asks = graph.find((a) => a.hitl.require_approval_for.length > 0) ?? supervisor;
  return { timeoutMs: parseDuration(asks.hitl.timeout) * 1000, onTimeout: asks.hitl.on_timeout };
}

async function pendingFor(params: TurnParams) {
  return db
    .select()
    .from(approvals)
    .where(and(eq(approvals.organizationId, params.organizationId), eq(approvals.agentRunId, params.runId), eq(approvals.status, "pending")));
}

async function logRun(params: TurnParams, level: "info" | "warn", message: string) {
  await db.insert(agentEvents).values({ agentRunId: params.runId, organizationId: params.organizationId, level, step: "approval", message });
}

/** Rejects every approval of this run that is still pending, telling the customer the organization didn't answer in time. */
export async function expirePending(params: TurnParams): Promise<number> {
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, params.organizationId)).limit(1);
  if (!organization) return 0;
  let n = 0;
  for (const a of await pendingFor(params)) {
    const ctx = a.context as { bookingId?: string; orderId?: string };
    const r = ctx.bookingId
      ? await decideBooking(organization, ctx.bookingId, "reject", { timedOut: true })
      : ctx.orderId
        ? await decideOrder(organization, ctx.orderId, "reject", { timedOut: true })
        : null;
    if (r?.ok) n++;
  }
  return n;
}

/** Marks a run finished once nothing is waiting any more (the owner decisions normally do this themselves). */
async function closeRun(params: TurnParams) {
  await db
    .update(agentRuns)
    .set({ status: "completed", finishedAt: new Date() })
    .where(and(eq(agentRuns.id, params.runId), eq(agentRuns.organizationId, params.organizationId), eq(agentRuns.status, "waiting_for_approval")));
}

const MAX_WAITS = 6;

export async function awaitOwnerDecision(params: TurnParams, wait: DurableWait): Promise<"decided" | "expired" | "escalated"> {
  const def = getAgent(params.agentId);
  if (!def) return "decided";
  const policy = approvalPolicyOf(def);
  const startedAt = await wait.do("clock-start", async () => Date.now());

  for (let i = 0; i < MAX_WAITS; i++) {
    const open = await wait.do(`pending-${i}`, async () => (await pendingFor(params)).length);
    if (open === 0) {
      await wait.do("close", async () => {
        await closeRun(params);
        return null;
      });
      return "decided";
    }
    const nowMs = await wait.do(`clock-${i}`, async () => Date.now());
    const remaining = policy.timeoutMs - (nowMs - startedAt);
    let timedOut = remaining <= 0;
    if (!timedOut) {
      try {
        await wait.waitForEvent(`owner-${i}`, { type: OWNER_DECISION_EVENT, timeoutMs: remaining });
      } catch {
        timedOut = true;
      }
    }
    if (!timedOut) continue; // the owner acted on one of them; check what is still open
    if (policy.onTimeout === "escalate") {
      await wait.do("escalate", async () => {
        await logRun(params, "warn", "Approval timed out; on_timeout is 'escalate' but there is no escalation channel yet — left pending.");
        return null;
      });
      return "escalated";
    }
    await wait.do("expire", async () => {
      const n = await expirePending(params);
      await logRun(params, "warn", `Approval timed out after ${Math.round(policy.timeoutMs / 3_600_000)} h — ${n} request(s) rejected.`);
      await closeRun(params);
      return null;
    });
    return "expired";
  }
  return "decided";
}
