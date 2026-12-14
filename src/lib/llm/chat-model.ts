import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { AIMessage, BaseMessage } from "@langchain/core/messages";
import type { LLMResult } from "@langchain/core/outputs";
import type { Runnable } from "@langchain/core/runnables";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { ChatGoogle } from "@langchain/google";
import { env } from "@/lib/env";
import { bump } from "@/domain/usage/meter";
import { buildLadder, hasProviderKey, logLine, setRunModel } from "./index";
import type { ModelChoice } from "./models";
import { estimateCostUsd } from "./pricing";
import { hasHeadroom } from "./quota";
import { LlmError, type AgentName, type LlmProviderName } from "./types";
import { recordUsage } from "./usage";

/**
 * LangChain chat models for the organization agents.
 *
 * What LangChain gives us here: one chat-model interface across providers, native tool calling
 * (`bindTools`), message types, callbacks and `withFallbacks`. What stays ours: *which* models are allowed
 * (the agent's ladder, API keys, daily free-tier headroom) and the usage ledger, so a LangChain model is
 * built only after those checks and a callback writes every call to `ai_usage` and the run log.
 */

export type ChatModelFactory = (
  choice: ModelChoice,
  opts: { temperature: number; callbacks: BaseCallbackHandler[] },
) => BaseChatModel | null;

/** Providers whose LangChain package is installed. Others return null and are skipped on the ladder. */
export const defaultChatModelFactory: ChatModelFactory = (choice, { temperature, callbacks }) => {
  if (choice.provider === "gemini") {
    return new ChatGoogle({
      model: choice.model,
      apiKey: env.GEMINI_API_KEY,
      temperature,
      // Gemini 3 "thinks" before answering; agent turns are short decisions, so keep it cheap and quick.
      thinkingLevel: "low",
      callbacks,
    });
  }
  return null;
};

/** Writes each model call to the usage ledger and the run log (which the organization's Run log tab shows). */
export class LedgerHandler extends BaseCallbackHandler {
  name = "usage-ledger";
  // Serverless: the call must not return before the ledger row is written.
  awaitHandlers = true;

  constructor(
    private readonly ctx: {
      userId: string;
      agent: AgentName;
      runId?: string | null;
      organizationId?: string;
      provider: LlmProviderName;
      model: string;
      /** True for every rung except the first, so the log can say it is a fallback. */
      fallback: boolean;
    },
  ) {
    super();
  }

  async handleChatModelStart() {
    const { ctx } = this;
    await setRunModel(ctx.runId, ctx.provider, ctx.model);
    await logLine(ctx.runId, ctx.userId, `${ctx.fallback ? "Falling back to " : "Calling "}${ctx.provider}/${ctx.model}…`, "info", ctx.organizationId);
  }

  async handleLLMEnd(output: LLMResult) {
    const { ctx } = this;
    const msg = output.generations?.[0]?.[0] as { message?: AIMessage } | undefined;
    const u = msg?.message?.usage_metadata;
    const usage = { inputTokens: u?.input_tokens ?? null, outputTokens: u?.output_tokens ?? null };
    await logLine(ctx.runId, ctx.userId, `${ctx.provider}/${ctx.model} responded · ${usage.inputTokens ?? "?"}→${usage.outputTokens ?? "?"} tokens`, "info", ctx.organizationId);
    try {
      await recordUsage({
        userId: ctx.userId,
        organizationId: ctx.organizationId ?? null,
        agentRunId: ctx.runId ?? null,
        agentName: ctx.agent,
        provider: ctx.provider,
        model: ctx.model,
        usage,
        estimatedCostUsd: estimateCostUsd(ctx.model, usage),
        cached: false,
      });
    } catch {
      // the ledger must never break a customer's chat
    }
    // The organization's own counters (what its Usage page and allowance are read from).
    if (ctx.organizationId) {
      await bump(ctx.organizationId, {
        ai_calls: 1,
        input_tokens: usage.inputTokens ?? 0,
        output_tokens: usage.outputTokens ?? 0,
        model_fallbacks: ctx.fallback ? 1 : 0,
      });
    }
  }

  async handleLLMError(err: unknown) {
    const { ctx } = this;
    const status = (err as { status?: number })?.status;
    await logLine(ctx.runId, ctx.userId, `${ctx.provider}/${ctx.model} failed${status ? ` (HTTP ${status})` : ""}: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`, "warn", ctx.organizationId);
  }
}

export interface OrganizationModelArgs {
  userId: string;
  agent: AgentName;
  runId?: string | null;
  organizationId?: string;
  /** The agent definition's own model (YAML); tried first. */
  preferred?: ModelChoice;
  temperature: number;
  tools: StructuredToolInterface[];
  factory?: ChatModelFactory;
}

export type OrganizationModel = Runnable<BaseMessage[], AIMessage>;

/**
 * The model to call for one agent decision: the first allowed rung of the agent's ladder with the tools
 * bound, falling back to the next rung when a call fails (rate limit, outage). A rung is allowed when
 * its provider has an API key and a LangChain integration, and — except for the last rung, which is
 * always tried — its daily free-tier quota isn't spent.
 */
export async function getOrganizationModel(args: OrganizationModelArgs): Promise<OrganizationModel> {
  const factory = args.factory ?? defaultChatModelFactory;
  const ladder = (await buildLadder(args.userId, args.agent, args.preferred)).filter((c) => hasProviderKey(c.provider));

  const usable: ModelChoice[] = [];
  for (let i = 0; i < ladder.length; i++) {
    const c = ladder[i];
    const isLast = i === ladder.length - 1;
    if (!isLast && !(await hasHeadroom(args.userId, c))) {
      await logLine(args.runId, args.userId, `${c.provider}/${c.model} out of daily quota — trying next`, "warn", args.organizationId);
      continue;
    }
    usable.push(c);
  }

  const models: OrganizationModel[] = [];
  for (const c of usable) {
    const handler = new LedgerHandler({
      userId: args.userId,
      agent: args.agent,
      runId: args.runId,
      organizationId: args.organizationId,
      provider: c.provider,
      model: c.model,
      fallback: models.length > 0,
    });
    const chat = factory(c, { temperature: args.temperature, callbacks: [handler] });
    if (!chat) continue;
    // A plain call (no tools, e.g. transcribing a voice note) needs no tool-calling support.
    if (args.tools.length === 0) {
      models.push(chat as unknown as OrganizationModel);
      continue;
    }
    if (!chat.bindTools) throw new LlmError(`${c.provider}/${c.model} doesn't support tool calling`, c.provider);
    models.push(chat.bindTools(args.tools) as unknown as OrganizationModel);
  }
  if (models.length === 0) throw new LlmError("No AI provider is available for this agent (no API key or LangChain integration)", "gemini");
  const [first, ...rest] = models;
  return rest.length ? (first.withFallbacks({ fallbacks: rest }) as unknown as OrganizationModel) : first;
}
