import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, gt, gte } from "drizzle-orm";
import { getAgent } from "@/control-plane/registry";
import { settingsOf } from "@/domain/booking/settings";
import { db } from "@/lib/db";
import { agentEvents, agentRuns, conversations, messages, shopAgents, type Shop } from "@/lib/db/schema";
import { runStructured } from "@/lib/llm";
import { getOwnerUserId } from "@/lib/owner";
import { MAX_MESSAGE_CHARS } from "../guardrails";
import { actionSchema, FALLBACK_REPLY, runAgentGraph, type ChatTurn, type LlmCall } from "./runner";

/**
 * One customer message in, one agent reply out. This is the only place that touches
 * the conversation tables and the run log; the graph itself stays free of persistence.
 */

const AGENT_ID = "booking_agent" as const;
const MAX_MESSAGES_PER_CONVERSATION = 60;
const MIN_GAP_MS = 1500;

export type ChatResult =
  | { ok: true; reply: string; messageId: string; runId: string; status: "completed" | "waiting_for_approval" | "failed" }
  | { ok: false; code: "empty" | "too_long" | "unavailable" | "rate_limited" | "conversation_full" | "busy"; message: string };

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The real model call: the owner account pays, the run is tagged with the shop. */
export function defaultLlm(shop: Shop, runId: string, userId: () => Promise<string>): LlmCall {
  return async ({ agent, system, prompt }) => {
    const { data } = await runStructured({
      userId: await userId(),
      agent: AGENT_ID,
      agentRunId: runId,
      shopId: shop.id,
      schema: actionSchema,
      schemaName: "agent_action",
      system,
      prompt,
      temperature: agent.model.temperature,
      cache: false, // customer chats are never identical, and a cached tool call would skip the booking
      preferred: { provider: agent.model.provider, model: agent.model.model },
    });
    return data;
  };
}

export interface ChatDeps {
  llm?: LlmCall;
  now?: Date;
  /** Tests turn the anti-flood gap off. */
  minGapMs?: number;
}

export async function handleCustomerMessage(
  shop: Shop,
  token: string,
  rawText: string,
  deps: ChatDeps = {},
): Promise<ChatResult> {
  const now = deps.now ?? new Date();
  const text = rawText.trim();
  if (!text) return { ok: false, code: "empty", message: "Type a message first." };
  if (text.length > MAX_MESSAGE_CHARS) return { ok: false, code: "too_long", message: `Please keep messages under ${MAX_MESSAGE_CHARS} characters.` };

  const def = getAgent(AGENT_ID);
  if (shop.status !== "active" || !def) return { ok: false, code: "unavailable", message: "This shop's assistant isn't available right now." };
  const [enabled] = await db
    .select({ id: shopAgents.id })
    .from(shopAgents)
    .where(and(eq(shopAgents.shopId, shop.id), eq(shopAgents.agentId, AGENT_ID), eq(shopAgents.enabled, true)))
    .limit(1);
  if (!enabled) return { ok: false, code: "unavailable", message: "This shop's assistant isn't available right now." };

  // Daily cap per shop: one customer (or a script) can't burn the shared model quota.
  const cap = settingsOf(shop).daily_run_cap;
  const [{ n: runsToday }] = await db
    .select({ n: count() })
    .from(agentRuns)
    .where(and(eq(agentRuns.shopId, shop.id), eq(agentRuns.agentName, AGENT_ID), gte(agentRuns.createdAt, new Date(Date.now() - 24 * 3600_000))));
  if (runsToday >= cap) return { ok: false, code: "busy", message: "We're getting a lot of messages today. Please contact the shop directly." };

  // Conversation (one per anonymous browser token).
  const externalId = tokenHash(token);
  await db
    .insert(conversations)
    .values({ shopId: shop.id, channel: "web", externalId })
    .onConflictDoNothing();
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.shopId, shop.id), eq(conversations.channel, "web"), eq(conversations.externalId, externalId)))
    .limit(1);

  const [{ n: msgCount }] = await db.select({ n: count() }).from(messages).where(eq(messages.conversationId, conv.id));
  if (msgCount >= MAX_MESSAGES_PER_CONVERSATION) return { ok: false, code: "conversation_full", message: "This chat is full. Please contact the shop directly." };

  const [lastCustomer] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), eq(messages.role, "customer")))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (lastCustomer && Date.now() - lastCustomer.at.getTime() < (deps.minGapMs ?? MIN_GAP_MS)) return { ok: false, code: "rate_limited", message: "One moment — you're sending messages too quickly." };

  await db.insert(messages).values({ shopId: shop.id, conversationId: conv.id, role: "customer", content: text });

  const [run] = await db
    .insert(agentRuns)
    .values({
      userId: null,
      shopId: shop.id,
      agentName: AGENT_ID,
      status: "running",
      triggerSource: "manual",
      inputSummary: { channel: "web", conversationId: conv.id, chars: text.length },
      startedAt: new Date(),
    })
    .returning();

  const emit = async (e: { level: "info" | "warn" | "error"; step: string; message: string; data?: unknown }) => {
    try {
      await db.insert(agentEvents).values({ agentRunId: run.id, shopId: shop.id, level: e.level, step: e.step, message: e.message, data: e.data ?? null });
    } catch {
      /* logging must never break a chat */
    }
  };

  const rows = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, conv.id))
    .orderBy(desc(messages.createdAt))
    .limit(20);
  const history: ChatTurn[] = rows
    .reverse()
    .flatMap((r) => (r.role === "customer" || r.role === "agent" || r.role === "owner" ? [{ role: r.role, content: r.content }] : []));

  let reply = FALLBACK_REPLY;
  let status: "completed" | "waiting_for_approval" | "failed" = "failed";
  let error: string | null = null;
  let result: unknown = null;
  try {
    const out = await runAgentGraph({
      supervisor: def,
      shop,
      conversationId: conv.id,
      runId: run.id,
      history,
      now,
      llm: deps.llm ?? defaultLlm(shop, run.id, getOwnerUserId),
      emit,
    });
    reply = out.reply;
    status = out.outcome !== "ok" ? "failed" : out.needsApproval ? "waiting_for_approval" : "completed";
    if (out.outcome !== "ok") error = `Stopped: ${out.outcome}`;
    result = { outcome: out.outcome, llmCalls: out.llmCalls, effects: out.effects };
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    await emit({ level: "error", step: "run", message: `Run failed: ${error}` });
  }

  const [saved] = await db.insert(messages).values({ shopId: shop.id, conversationId: conv.id, role: "agent", content: reply, agentRunId: run.id }).returning({ id: messages.id });
  await db
    .update(agentRuns)
    .set({ status, error, result, finishedAt: new Date() })
    .where(eq(agentRuns.id, run.id));
  await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conv.id));
  return { ok: true, reply, messageId: saved.id, runId: run.id, status };
}

/** What the chat page shows: the whole conversation, or only what is new since a message. */
export async function listConversation(shop: Shop, token: string, afterMessageId?: string) {
  const [conv] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.shopId, shop.id), eq(conversations.channel, "web"), eq(conversations.externalId, tokenHash(token))))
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
