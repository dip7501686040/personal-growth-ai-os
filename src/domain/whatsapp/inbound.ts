import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { automations, messages, organizations, websites } from "@/lib/db/schema";
import { visitorHash } from "@/domain/usage/guards";
import { submitCustomerMessage, type ChatAgentId, type ChatDeps } from "@/execution-plane/graph/chat";
import { getWhatsAppSender, type WhatsAppSender } from "@/lib/whatsapp/client";
import type { InboundMessage } from "@/lib/whatsapp/payload";

/**
 * A customer's WhatsApp message arriving through the webhook becomes a normal agent turn, with these differences
 * from the web chat: the organization and agent come from the business number written to (an automation with
 * that `phone_number_id`), the conversation is keyed by the customer's number, and the reply is sent back
 * through WhatsApp (domain/whatsapp/deliver.ts, called when the turn finishes).
 */

export type InboundOutcome =
  | { status: "ignored"; reason: string }
  | { status: "duplicate" }
  | { status: "unsupported" }
  | { status: "refused"; message: string }
  | { status: "accepted"; runId: string };

export interface InboundDeps extends Pick<ChatDeps, "llm" | "now" | "minGapMs"> {
  sender?: WhatsAppSender;
}

const UNSUPPORTED = "Sorry, I can only read text messages here. Could you type your message?";

/** One conversation per customer per agent, like the web chat (the booking agent keeps the plain number). */
export const conversationKey = (from: string, agentId: string) => (agentId === "booking_agent" ? from : `${from}:${agentId}`);

export async function handleInboundMessage(msg: InboundMessage, deps: InboundDeps = {}): Promise<InboundOutcome> {
  const send = deps.sender ?? getWhatsAppSender();

  // Which automation owns this number. `setup` lets the admin test with Meta's test number before going live.
  const [automation] = await db
    .select()
    .from(automations)
    .where(and(eq(automations.phoneNumberId, msg.phoneNumberId), eq(automations.kind, "agent"), inArray(automations.status, ["setup", "live"])))
    .limit(1);
  if (!automation || !automation.agentId) return { status: "ignored", reason: "no active automation for this number" };

  const [organization] = await db.select().from(organizations).where(eq(organizations.id, automation.organizationId)).limit(1);
  if (!organization || organization.status !== "active") return { status: "ignored", reason: "organization not active" };
  // The agent must still be assigned to the organization (a website row, whatever its status).
  const [assigned] = await db
    .select({ id: websites.id })
    .from(websites)
    .where(and(eq(websites.organizationId, organization.id), eq(websites.agentId, automation.agentId)))
    .limit(1);
  if (!assigned) return { status: "ignored", reason: "agent not assigned to the organization" };

  // Meta delivers a message again if it didn't get a quick 200: never answer one twice.
  const [seen] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.organizationId, organization.id), eq(messages.externalId, msg.messageId)))
    .limit(1);
  if (seen) return { status: "duplicate" };

  const reply = (body: string) => send({ phoneNumberId: msg.phoneNumberId, to: msg.from, body });
  if (msg.type !== "text" || !msg.text) {
    await reply(UNSUPPORTED);
    return { status: "unsupported" };
  }

  const agentId = automation.agentId as ChatAgentId;
  const result = await submitCustomerMessage(organization, msg.from, msg.text, {
    agentId,
    channel: "whatsapp",
    externalId: conversationKey(msg.from, agentId),
    channelAccount: msg.phoneNumberId,
    externalMessageId: msg.messageId,
    visitor: visitorHash(msg.from),
    llm: deps.llm,
    now: deps.now,
    minGapMs: deps.minGapMs,
  });
  if (!result.ok) {
    // Quota, rate limits, a full chat…: the reason is already worded for the customer.
    if (result.code !== "empty") await reply(result.message);
    return { status: "refused", message: result.message };
  }
  return { status: "accepted", runId: result.runId };
}
