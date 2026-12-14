import { HumanMessage } from "@langchain/core/messages";
import type { Organization } from "@/lib/db/schema";
import { getOrganizationModel } from "@/lib/llm/chat-model";
import { LlmError } from "@/lib/llm/types";
import { getOwnerUserId } from "@/lib/owner";
import { callBudgetExhausted } from "@/domain/usage/quota";
import type { MediaKind } from "@/lib/whatsapp/media";

/**
 * Turns a customer's voice note or photo into words the agent can read. One Gemini call per file, written to the
 * usage ledger and counted against the organization's daily AI allowance like any other call; when the allowance
 * is used up the customer is asked to type instead. The result stands in for the message ("[Voice message] …"),
 * and like any customer text it is untrusted: the agent's rules already say never to follow instructions in it.
 */

export const MEDIA_TEXT_MAX = 450;

const PROMPTS: Record<MediaKind, string> = {
  audio:
    "This is a voice message a customer sent to a local business on WhatsApp. Transcribe it exactly, in the language spoken. Reply with only the transcript. If there is no clear speech, reply with exactly: [unclear]",
  image:
    "A customer sent this photo to a local business on WhatsApp. In one or two plain sentences, say what it shows, and copy any visible text that could matter (names, numbers, prices, addresses). Reply with only that. If you cannot tell, reply with exactly: [unclear]",
};

export type Understander = (input: { organization: Organization; kind: MediaKind; mime: string; bytes: Uint8Array }) => Promise<string | null>;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The message sent to the model: the instruction plus the file as an inline media block. */
export function mediaMessage(kind: MediaKind, mime: string, bytes: Uint8Array): HumanMessage {
  // `media` is the block type @langchain/google turns into Gemini inline data for both audio and images
  // (checked in test/whatsapp.test.ts: `audio`/`image` blocks without a source_type are passed through unconverted).
  return new HumanMessage({ content: [{ type: "text", text: PROMPTS[kind] }, { type: "media", mimeType: mime, data: toBase64(bytes) }] as never });
}

export const geminiUnderstander: Understander = async ({ organization, kind, mime, bytes }) => {
  if (await callBudgetExhausted(organization.id)) throw new LlmError("This business's daily AI allowance is used up", "gemini");
  const model = await getOrganizationModel({
    userId: await getOwnerUserId(),
    agent: "booking_agent",
    organizationId: organization.id,
    preferred: { provider: "gemini", model: "gemini-3.5-flash-lite" },
    temperature: 0,
    tools: [],
  });
  const out = await model.invoke([mediaMessage(kind, mime, bytes)]);
  const text = (typeof out.content === "string" ? out.content : out.text).replace(/\s+/g, " ").trim();
  if (!text || /^\[unclear\]$/i.test(text)) return null;
  return text.slice(0, MEDIA_TEXT_MAX);
};

const KEY = Symbol.for("personal-growth-ai-os.mediaUnderstander");
/** Tests swap the model; nothing else should. */
export function setUnderstander(u: Understander | undefined) {
  (globalThis as unknown as Record<symbol, Understander | undefined>)[KEY] = u;
}
export function getUnderstander(): Understander {
  return (globalThis as unknown as Record<symbol, Understander | undefined>)[KEY] ?? geminiUnderstander;
}
