import { AIMessage, type BaseMessage } from "@langchain/core/messages";

/** A scripted model decision: either a tool call or a plain-text reply, as the chat model would return it. */
export type Scripted = AIMessage;

let n = 0;
/** The model asks to call a tool. */
export const tool = (name: string, args: Record<string, unknown>): Scripted =>
  new AIMessage({ content: "", tool_calls: [{ id: `call_${++n}`, name, args, type: "tool_call" }] });
/** The model answers the customer. */
export const reply = (text: string): Scripted => new AIMessage(text);

const textOf = (m: BaseMessage) => (typeof m.content === "string" ? m.content : m.text);

/** A model that plays back a script and records who was asked and everything it was shown (system prompt included). */
export function scripted(actions: Scripted[]) {
  const asked: { agent: string; prompt: string; tools: string[] }[] = [];
  const llm = async (req: { agent: { id: string }; messages: BaseMessage[]; tools: { name: string }[] }) => {
    asked.push({ agent: req.agent.id, prompt: req.messages.map(textOf).join("\n"), tools: req.tools.map((t) => t.name) });
    const next = actions.shift();
    if (!next) throw new Error("script ran out");
    return next;
  };
  return { llm: llm as never, asked, calls: () => asked.length };
}
