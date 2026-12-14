import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { automations, messages, organizations, websites } from "@/lib/db/schema";
import { visitorHash } from "@/domain/usage/guards";
import { submitCustomerMessage, type ChatAgentId, type ChatDeps } from "@/execution-plane/graph/chat";
import { getWhatsAppSender, type WhatsAppSender } from "@/lib/whatsapp/client";
import { SILENT_TYPES, type InboundMessage } from "@/lib/whatsapp/payload";
import { getMediaFetcher, type MediaFetcher } from "@/lib/whatsapp/media";
import { MEDIA_TEXT_MAX, getUnderstander, type Understander } from "./media-understanding";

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
  fetchMedia?: MediaFetcher;
  understand?: Understander;
}

const UNSUPPORTED = "Sorry, I can only read text, voice notes and photos here. Could you type your message?";
const TOO_LARGE = "That file is too large for me to open. Could you type your message instead?";
const CANT_OPEN = "I couldn't open that. Could you type your message instead?";
const CANT_MAKE_OUT = "I couldn't make that out. Could you type your message instead?";
const BUSY = "I can't listen to voice notes or look at photos right now. Could you type your message instead?";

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
  // A reaction emoji or a system notice isn't a question: never answer it.
  if (SILENT_TYPES.has(msg.type)) return { status: "ignored", reason: `${msg.type} message` };

  // What the customer said, in words: typed text, a tapped button or shared location, a caption, or what a
  // voice note or photo says (see media-understanding.ts).
  let text = msg.text;
  if (msg.media && (msg.type === "audio" || msg.type === "image")) {
    const kind = msg.type;
    const file = await (deps.fetchMedia ?? getMediaFetcher())(msg.media.id, kind);
    if (!file.ok) {
      await reply(file.reason === "too_large" ? TOO_LARGE : CANT_OPEN);
      return { status: "unsupported" };
    }
    let described: string | null;
    try {
      described = await (deps.understand ?? getUnderstander())({ organization, kind, mime: file.mime, bytes: file.bytes });
    } catch (e) {
      console.error("[whatsapp] could not read a media message", e instanceof Error ? e.message : e);
      await reply(BUSY);
      return { status: "unsupported" };
    }
    if (!described) {
      await reply(CANT_MAKE_OUT);
      return { status: "unsupported" };
    }
    const label = kind === "image" ? "Photo" : msg.media.voice ? "Voice message" : "Audio message";
    text = `[${label}] ${described.slice(0, MEDIA_TEXT_MAX)}${msg.text ? ` Caption: ${msg.text}` : ""}`;
  }
  if (!text) {
    await reply(UNSUPPORTED);
    return { status: "unsupported" };
  }

  const agentId = automation.agentId as ChatAgentId;
  const result = await submitCustomerMessage(organization, msg.from, text, {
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
