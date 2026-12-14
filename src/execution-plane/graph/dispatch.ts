/**
 * The seam between the agent runtime and whatever durable executor the platform offers. This file imports
 * nothing from the runtime so tools, the chat runtime and the approval wait can all use it without cycles.
 */

import type { ChatEvent } from "./sse-hub";

export type ChatAgentId = "booking_agent" | "order_agent";

/** Everything a turn needs to run later (and elsewhere): plain JSON, ids only. */
export type TurnParams = {
  organizationId: string;
  agentId: ChatAgentId;
  conversationId: string;
  runId: string;
  /** ISO time the customer's message was accepted; the turn's idea of "now". */
  nowIso: string;
};

/**
 * Where turns run when the platform provides a durable executor (a Cloudflare Workflow, registered by
 * src/execution-plane/worker/app.ts). Without one — Node, tests, `next dev` — a turn runs inline in the request.
 */
export interface TurnDispatcher {
  start(params: TurnParams): Promise<void>;
  /** Wakes a run that is waiting for the owner (no-op if it isn't). */
  sendEvent(runId: string, type: string, payload: unknown): Promise<void>;
  /** Pushes a hint to the browsers watching a conversation (see sse-hub.ts). */
  publish?(conversationId: string, event: ChatEvent): Promise<void>;
  /** A live event stream for a conversation. Absent where there is no push channel (the page then polls). */
  subscribe?(conversationId: string, signal: AbortSignal): Promise<Response>;
}
const DISPATCH_KEY = Symbol.for("personal-growth-ai-os.turnDispatcher");
export function setTurnDispatcher(d: TurnDispatcher | undefined) {
  (globalThis as unknown as Record<symbol, TurnDispatcher | undefined>)[DISPATCH_KEY] = d;
}
export function getTurnDispatcher(): TurnDispatcher | undefined {
  return (globalThis as unknown as Record<symbol, TurnDispatcher | undefined>)[DISPATCH_KEY];
}

export const OWNER_DECISION_EVENT = "owner-decision";

/** Tells a waiting run the owner has acted. Best effort: the decision itself is already saved. */
export async function notifyOwnerDecision(runId: string | null | undefined): Promise<void> {
  if (!runId) return;
  try {
    await getTurnDispatcher()?.sendEvent(runId, OWNER_DECISION_EVENT, {});
  } catch {
    /* the instance may have finished already */
  }
}

/** Tells the browsers watching a conversation that something changed. Best effort, never throws. */
export async function notifyConversation(conversationId: string | null | undefined, event: ChatEvent = { type: "sync" }): Promise<void> {
  if (!conversationId) return;
  try {
    await getTurnDispatcher()?.publish?.(conversationId, event);
  } catch {
    /* the stream is an optimisation; the page can always poll */
  }
}
