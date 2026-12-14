/**
 * The durable agent turn: one Cloudflare Workflow instance per customer message (instance id = agent run id).
 *
 *   1. executeTurn      every model call, tool call and log line is a `step.do` — retried on failure, and
 *                       stored so a replay never calls the model or books twice. A step gets its own CPU
 *                       budget (10 ms on the free plan), so a multi-call turn doesn't run into the per-request limit.
 *   2. awaitOwnerDecision  if the turn left a booking/order pending, `waitForEvent` until the owner acts or the
 *                       agent's `hitl.timeout` passes (then `hitl.on_timeout`, i.e. reject + tell the customer).
 *
 * The logic lives in ../graph/*; this file only adapts it to the Workflows API.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { runWithDbScope } from "@/lib/db/request-scope";
import { awaitOwnerDecision } from "../graph/approval-wait";
import { executeTurn, type TurnParams } from "../graph/chat";
import type { StepFn } from "../graph/runner";

interface Env {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
}

export class AgentTurnWorkflow extends WorkflowEntrypoint<Env, TurnParams> {
  async run(event: Readonly<WorkflowEvent<TurnParams>>, step: WorkflowStep): Promise<string> {
    const connectionString = this.env.HYPERDRIVE?.connectionString ?? this.env.DATABASE_URL;
    // Each step runs in its own invocation context, so it needs its own database scope.
    const inDb = <T>(fn: () => Promise<T>) => (connectionString ? runWithDbScope(connectionString, fn) : fn());

    const run: StepFn = (name, fn, opts) =>
      step.do(
        name,
        { retries: { limit: opts?.retries ?? 0, delay: "2 seconds", backoff: "exponential" }, timeout: "90 seconds" },
        // Step results are stored as JSON.
        (() => inDb(fn)) as () => Promise<never>,
      ) as ReturnType<typeof fn>;

    // Instances started before the shop -> organization rename carry `shopId`; accept it for the one release
    // while they drain (an instance can wait days for the owner's decision).
    const raw = event.payload as TurnParams & { shopId?: string };
    const params: TurnParams = raw.organizationId ? raw : { ...raw, organizationId: raw.shopId as string };
    const outcome = await executeTurn(params, { step: run });
    if (outcome.status !== "waiting_for_approval") return outcome.status;

    const result = await awaitOwnerDecision(params, {
      do: run,
      waitForEvent: (name, o) => step.waitForEvent(name, { type: o.type, timeout: o.timeoutMs }),
    });
    return `${outcome.status}:${result}`;
  }
}
