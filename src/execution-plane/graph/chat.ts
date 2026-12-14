import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, gt, gte, sql } from "drizzle-orm";
import { getAgent } from "@/control-plane/registry";
import { db } from "@/lib/db";
import { agentEvents, agentRuns, conversations, messages, organizations, type Organization } from "@/lib/db/schema";
import { getOrganizationModel } from "@/lib/llm/chat-model";
import { LlmError } from "@/lib/llm/types";
import { bump } from "@/domain/usage/meter";
import { callBudgetExhausted, checkNewTurn } from "@/domain/usage/quota";
import { MAX_TURNS_PER_VISITOR_PER_DAY, bumpVisitor, visitorTurnsToday } from "@/domain/usage/guards";
import { getOwnerUserId } from "@/lib/owner";
import { isWebsiteLive } from "@/domain/websites/service";
import { deliverPending } from "@/domain/whatsapp/deliver";
import { MAX_MESSAGE_CHARS } from "../guardrails";
import { getTurnDispatcher, notifyConversation, type ChatAgentId, type TurnParams } from "./dispatch";
import { FALLBACK_REPLY, runAgentGraph, type ChatTurn, type LlmCall, type StepFn } from "./runner";

/**
 * One customer message in, one agent reply out. This is the only place that touches
 * the conversation tables and the run log; the graph itself stays free of persistence.
 */

export type { ChatAgentId } from "./dispatch";
const DEFAULT_AGENT: ChatAgentId = "booking_agent";
const MAX_MESSAGES_PER_CONVERSATION = 60;
const MIN_GAP_MS = 1500;
/** A `running` turn older than this is treated as dead, so a crash can't lock a chat. */
const IN_FLIGHT_MS = 3 * 60_000;

export type ChatResult =
  | { ok: true; reply: string; messageId: string; runId: string; status: "completed" | "waiting_for_approval" | "failed" }
  | { ok: false; code: "empty" | "too_long" | "unavailable" | "rate_limited" | "conversation_full" | "busy"; message: string };

/** One conversation per browser per agent (an organization can run both). The booking key stays as it was. */
const tokenHash = (token: string, agentId: ChatAgentId = DEFAULT_AGENT) =>
  createHash("sha256").update(agentId === DEFAULT_AGENT ? token : `${token}:${agentId}`).digest("hex");

/** The real model call: a LangChain chat model with the agent's tools bound. The owner account pays, the run is tagged with the organization. */
export function defaultLlm(organization: Organization, runId: string, userId: () => Promise<string>, agentId: ChatAgentId): LlmCall {
  return async ({ agent, messages, tools }) => {
    // A runaway turn can't spend past the organization's allowance (it may finish a little over, see CALL_GRACE).
    if (await callBudgetExhausted(organization.id)) throw new LlmError("This business's daily AI allowance is used up", "gemini");
    const model = await getOrganizationModel({
      userId: await userId(),
      agent: agentId,
      runId,
      organizationId: organization.id,
      preferred: { provider: agent.model.provider, model: agent.model.model },
      temperature: agent.model.temperature,
      tools,
    });
    return model.invoke(messages);
  };
}

export interface ChatDeps {
  /** Which of the organization's agents the customer is talking to. Defaults to the booking agent. */
  agentId?: ChatAgentId;
  llm?: LlmCall;
  now?: Date;
  /** Tests turn the anti-flood gap off. */
  minGapMs?: number;
  /** Hashed address of the caller (see visitorHash); one visitor can start only so many turns a day in an organization. */
  visitor?: string;
  /** Where the message came from. Web chats need the agent's website live; WhatsApp ones need a live automation (checked by the caller). */
  channel?: "web" | "whatsapp";
  /** Overrides the web conversation key: WhatsApp uses the customer's number (see domain/whatsapp/inbound.ts). */
  externalId?: string;
  /** WhatsApp: the business number id the customer wrote to, so replies go out from it. */
  channelAccount?: string;
  /** WhatsApp: Meta's id for this message, stored so a webhook retry is recognised. */
  externalMessageId?: string;
}

type Prepared = { ok: true; params: TurnParams } | Extract<ChatResult, { ok: false }>;

/** Validates the message against the organization's limits and records it, plus a `running` run row. */
export async function prepareTurn(organization: Organization, token: string, rawText: string, deps: ChatDeps = {}): Promise<Prepared> {
  const now = deps.now ?? new Date();
  const agentId = deps.agentId ?? DEFAULT_AGENT;
  const text = rawText.trim();
  if (!text) return { ok: false, code: "empty", message: "Type a message first." };
  if (text.length > MAX_MESSAGE_CHARS) return { ok: false, code: "too_long", message: `Please keep messages under ${MAX_MESSAGE_CHARS} characters.` };

  const def = getAgent(agentId);
  if (organization.status !== "active" || !def) return { ok: false, code: "unavailable", message: "This business's assistant isn't available right now." };
  const channel = deps.channel ?? "web";
  // A web chat needs the agent's website live: a draft or paused site has no customer chat.
  if (channel === "web" && !(await isWebsiteLive(organization.id, agentId))) return { ok: false, code: "unavailable", message: "This business's assistant isn't available right now." };

  // One visitor can't spend the organization's whole allowance.
  if (deps.visitor && (await visitorTurnsToday(organization.id, deps.visitor, now)) >= MAX_TURNS_PER_VISITOR_PER_DAY) {
    await bump(organization.id, { refused: 1 }, now);
    return { ok: false, code: "rate_limited", message: "You've sent a lot of messages today. Please contact the business directly." };
  }

  // The organization's daily allowance and the platform's free-tier pool: one customer (or a script) can't burn
  // everyone's quota. Refusing here, before anything is stored, also keeps a Workflow from starting.
  const refusal = await checkNewTurn(organization.id, agentId, now);
  if (refusal) {
    await bump(organization.id, { refused: 1 }, now);
    return { ok: false, code: "busy", message: refusal.message };
  }

  // Conversation (web: one per anonymous browser token; WhatsApp: one per customer number).
  const externalId = deps.externalId ?? tokenHash(token, agentId);
  await db
    .insert(conversations)
    .values({ organizationId: organization.id, channel, externalId, channelAccount: deps.channelAccount ?? null })
    .onConflictDoNothing();
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.organizationId, organization.id), eq(conversations.channel, channel), eq(conversations.externalId, externalId)))
    .limit(1);
  // The customer may write to a different number of the same organization later: reply from the one they used last.
  if (deps.channelAccount && conv.channelAccount !== deps.channelAccount) {
    await db.update(conversations).set({ channelAccount: deps.channelAccount }).where(eq(conversations.id, conv.id));
  }

  const [{ n: msgCount }] = await db.select({ n: count() }).from(messages).where(eq(messages.conversationId, conv.id));
  if (msgCount >= MAX_MESSAGES_PER_CONVERSATION) return { ok: false, code: "conversation_full", message: "This chat is full. Please contact the business directly." };

  const [lastCustomer] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), eq(messages.role, "customer")))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (lastCustomer && Date.now() - lastCustomer.at.getTime() < (deps.minGapMs ?? MIN_GAP_MS)) return { ok: false, code: "rate_limited", message: "One moment — you're sending messages too quickly." };

  // One turn at a time per chat: the agent is still answering the previous message.
  const [inFlight] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.organizationId, organization.id),
        eq(agentRuns.status, "running"),
        gte(agentRuns.createdAt, new Date(Date.now() - IN_FLIGHT_MS)),
        sql`${agentRuns.inputSummary}->>'conversationId' = ${conv.id}`,
      ),
    )
    .limit(1);
  if (inFlight) return { ok: false, code: "rate_limited", message: "I'm still answering your last message — one moment." };

  await db.insert(messages).values({ organizationId: organization.id, conversationId: conv.id, role: "customer", content: text, externalId: deps.externalMessageId ?? null });
  const [run] = await db
    .insert(agentRuns)
    .values({
      userId: null,
      organizationId: organization.id,
      agentName: agentId,
      status: "running",
      triggerSource: "manual",
      inputSummary: { channel, conversationId: conv.id, chars: text.length },
      startedAt: new Date(),
    })
    .returning({ id: agentRuns.id });
  await bump(organization.id, { messages: 1, runs: 1 }, now);
  if (deps.visitor) await bumpVisitor(organization.id, deps.visitor, now);

  return { ok: true, params: { organizationId: organization.id, agentId, conversationId: conv.id, runId: run.id, nowIso: now.toISOString() } };
}

export { setTurnDispatcher, getTurnDispatcher, type TurnDispatcher, type TurnParams } from "./dispatch";

/** What the customer sees while a tool runs. */
const STATUS_TEXT: Record<string, string> = {
  handoff: "Looking into that…",
  get_organization_info: "Checking the business's details…",
  list_services: "Looking at the services…",
  check_availability: "Checking availability…",
  create_booking: "Booking it…",
  lookup_booking: "Looking up your booking…",
  reschedule_booking: "Moving your booking…",
  cancel_booking: "Cancelling…",
  list_catalog: "Looking at the menu…",
  price_order: "Pricing your order…",
  place_order: "Sending your order to the business…",
  lookup_order: "Looking up your order…",
  cancel_order: "Cancelling your order…",
};

export type TurnOutcome = { reply: string; messageId: string; status: "completed" | "waiting_for_approval" | "failed" };

export interface ExecuteOpts {
  /** `step.do` inside a Workflow; inline when omitted. */
  step?: StepFn;
  llm?: LlmCall;
}

/**
 * Runs the agent graph for a prepared turn and stores the reply. Safe to replay inside a Workflow:
 * every read and write is a named step, and everything between steps is deterministic.
 */
export async function executeTurn(params: TurnParams, opts: ExecuteOpts = {}): Promise<TurnOutcome> {
  const step: StepFn = opts.step ?? ((_n, fn) => fn());
  const def = getAgent(params.agentId);

  const loaded = await step("load", async () => {
    const [organization] = await db.select().from(organizations).where(eq(organizations.id, params.organizationId)).limit(1);
    const [conv] = await db.select({ channel: conversations.channel, externalId: conversations.externalId }).from(conversations).where(eq(conversations.id, params.conversationId)).limit(1);
    // WhatsApp conversations are keyed by the customer's number ("<number>" or "<number>:<agent>").
    const digits = conv?.channel === "whatsapp" ? conv.externalId.split(":")[0].replace(/\D/g, "") : "";
    const customer = digits.length >= 7 && digits.length <= 15 ? { channel: "whatsapp" as const, phone: `+${digits}` } : undefined;
    const rows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.conversationId, params.conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(20);
    const history: ChatTurn[] = rows
      .reverse()
      .flatMap((r) => (r.role === "customer" || r.role === "agent" || r.role === "owner" ? [{ role: r.role, content: r.content }] : []));
    return { organization, history, customer };
  });
  // Across a Workflow step boundary dates arrive as ISO strings; nothing the agent reads from the organization is a date.
  const organization = loaded.organization as Organization | undefined;

  const emit = async (e: { level: "info" | "warn" | "error"; step: string; message: string; data?: unknown }) => {
    try {
      await db.insert(agentEvents).values({ agentRunId: params.runId, organizationId: params.organizationId, level: e.level, step: e.step, message: e.message, data: e.data ?? null });
    } catch {
      /* logging must never break a chat */
    }
  };

  let reply = FALLBACK_REPLY;
  let status: TurnOutcome["status"] = "failed";
  let error: string | null = null;
  let result: unknown = null;
  try {
    if (!organization || !def) throw new Error("Organization or agent no longer exists");
    const out = await runAgentGraph({
      supervisor: def,
      organization,
      conversationId: params.conversationId,
      runId: params.runId,
      history: loaded.history,
      customer: loaded.customer,
      now: new Date(params.nowIso),
      llm: opts.llm ?? defaultLlm(organization, params.runId, getOwnerUserId, params.agentId),
      emit,
      step,
      progress: (what) => notifyConversation(params.conversationId, { type: "status", text: STATUS_TEXT[what] ?? "Working on it…" }),
    });
    reply = out.reply;
    status = out.outcome !== "ok" ? "failed" : out.needsApproval ? "waiting_for_approval" : "completed";
    if (out.outcome !== "ok") error = `Stopped: ${out.outcome}`;
    result = { outcome: out.outcome, llmCalls: out.llmCalls, effects: out.effects };
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    await step("log-failure", async () => {
      await emit({ level: "error", step: "run", message: `Run failed: ${error}` });
      return null;
    });
  }

  const messageId = await step("finalize", async () => {
    // A replayed or retried finalize must not post the reply twice.
    const [existing] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, params.conversationId), eq(messages.agentRunId, params.runId), eq(messages.role, "agent")))
      .limit(1);
    let id = existing?.id;
    if (!id) {
      [{ id }] = await db
        .insert(messages)
        .values({ organizationId: params.organizationId, conversationId: params.conversationId, role: "agent", content: reply, agentRunId: params.runId })
        .returning({ id: messages.id });
    }
    await db.update(agentRuns).set({ status, error, result, finishedAt: new Date() }).where(eq(agentRuns.id, params.runId));
    if (status === "failed") await bump(params.organizationId, { failed_runs: 1 }, new Date(params.nowIso));
    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, params.conversationId));
    return id;
  });
  // WhatsApp chats: hand the reply to WhatsApp (a no-op for web chats).
  await step("deliver", async () => {
    await deliverPending(params.conversationId);
    return null;
  });
  // Tell anyone watching the chat that the reply is in, and that this turn is over.
  await step("notify", async () => {
    await notifyConversation(params.conversationId, { type: "sync" });
    await notifyConversation(params.conversationId, { type: "done" });
    return null;
  });
  return { reply, messageId, status };
}

/** Accepts a message and answers it in this request. Used by tests, scripts and Node. */
export async function handleCustomerMessage(organization: Organization, token: string, rawText: string, deps: ChatDeps = {}): Promise<ChatResult> {
  const prepared = await prepareTurn(organization, token, rawText, deps);
  if (!prepared.ok) return prepared;
  const out = await executeTurn(prepared.params, { llm: deps.llm });
  return { ok: true, reply: out.reply, messageId: out.messageId, runId: prepared.params.runId, status: out.status };
}

/**
 * What the chat API calls. With a durable executor available the turn is handed to it and the call returns
 * at once (`processing`); the page polls for the reply. Otherwise it behaves like handleCustomerMessage.
 */
export async function submitCustomerMessage(
  organization: Organization,
  token: string,
  rawText: string,
  deps: ChatDeps = {},
): Promise<ChatResult | { ok: true; processing: true; runId: string }> {
  const dispatcher = deps.llm ? undefined : getTurnDispatcher();
  if (!dispatcher) return handleCustomerMessage(organization, token, rawText, deps);
  const prepared = await prepareTurn(organization, token, rawText, deps);
  if (!prepared.ok) return prepared;
  try {
    await dispatcher.start(prepared.params);
  } catch (e) {
    // The executor refused (limits, outage): don't leave the customer hanging on a run that never starts.
    const message = e instanceof Error ? e.message : String(e);
    await db.update(agentRuns).set({ status: "failed", error: `Could not start: ${message}`, finishedAt: new Date() }).where(eq(agentRuns.id, prepared.params.runId));
    await db.insert(messages).values({ organizationId: organization.id, conversationId: prepared.params.conversationId, role: "agent", content: FALLBACK_REPLY, agentRunId: prepared.params.runId });
    await deliverPending(prepared.params.conversationId);
    return { ok: true, reply: FALLBACK_REPLY, messageId: "", runId: prepared.params.runId, status: "failed" };
  }
  return { ok: true, processing: true, runId: prepared.params.runId };
}

/** What the chat page shows: the whole conversation, or only what is new since a message. */
export async function listConversation(organization: Organization, token: string, afterMessageId?: string, agentId: ChatAgentId = DEFAULT_AGENT) {
  const [conv] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.organizationId, organization.id), eq(conversations.channel, "web"), eq(conversations.externalId, tokenHash(token, agentId))))
    .limit(1);
  if (!conv) return [];
  let since: Date | null = null;
  if (afterMessageId) {
    const [m] = await db
      .select({ at: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.conversationId, conv.id), eq(messages.id, afterMessageId)))
      .limit(1);
    since = m?.at ?? null;
  }
  return db
    .select({ id: messages.id, role: messages.role, content: messages.content, createdAt: messages.createdAt })
    .from(messages)
    .where(since ? and(eq(messages.conversationId, conv.id), gt(messages.createdAt, since)) : eq(messages.conversationId, conv.id))
    .orderBy(asc(messages.createdAt))
    .limit(100);
}

/** The conversation a browser token belongs to for this agent, if it has started one. */
export async function conversationIdFor(organization: Organization, token: string, agentId: ChatAgentId = DEFAULT_AGENT): Promise<string | null> {
  const [conv] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.organizationId, organization.id), eq(conversations.channel, "web"), eq(conversations.externalId, tokenHash(token, agentId))))
    .limit(1);
  return conv?.id ?? null;
}

/** Is a turn for this conversation running right now? Live streams are only worth opening while one is. */
export async function turnInFlight(organizationId: string, conversationId: string): Promise<boolean> {
  const [run] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.organizationId, organizationId),
        eq(agentRuns.status, "running"),
        gte(agentRuns.createdAt, new Date(Date.now() - IN_FLIGHT_MS)),
        sql`${agentRuns.inputSummary}->>'conversationId' = ${conversationId}`,
      ),
    )
    .limit(1);
  return !!run;
}
