import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { aiUsage } from "@/lib/db/schema";
import { getAgent } from "@/control-plane/registry";
import { geminiLimitsFor } from "@/lib/llm/quota";
import { quotaDayStart, quotaResetAt } from "@/lib/llm/quota-day";
import { WORKFLOW_STOP_AT, activeTurnSlots } from "./guards";
import { getOrganizationLimits, type OrganizationLimitValues } from "./limits";
import { usageToday, type DailyCounts } from "./meter";

/**
 * Free-tier accounting for the organization agents.
 *
 * Two budgets apply to every customer turn:
 *  - the organization's own allowance (`organization_limits`): model calls and turns per quota day, set by the admin;
 *  - the platform's pool: the Gemini free tier's daily request limit for the model the agents use, shared by
 *    every organization and by the owner's own agents. New turns stop at 90% of it, so the morning briefing and the
 *    owner's tools still have room.
 * Nothing here can cost money: there is no paid fallback model, so running out means customers are told to
 * contact the organization.
 */

/** New customer turns stop when the platform pool is this full. */
export const PLATFORM_STOP_AT = 0.9;
/** A turn already running may finish a little past the organization's allowance (about two turns' worth of calls). */
export const CALL_GRACE = 12;

export type QuotaRefusal = {
  reason: "organization_ai_calls" | "organization_runs" | "platform";
  /** Shown to the customer. */
  message: string;
};

export type PlatformPool = { model: string; used: number; limit: number; stopAt: number };

/** The model the organization agents ask for first, and how much of its daily free requests are gone. */
export async function platformPool(agentId: string, now: Date = new Date()): Promise<PlatformPool | null> {
  const choice = getAgent(agentId)?.model;
  if (!choice || choice.provider !== "gemini") return null;
  const limit = geminiLimitsFor(choice.model).rpd;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.provider, "gemini"),
        eq(aiUsage.model, choice.model),
        eq(aiUsage.cached, false),
        gte(aiUsage.createdAt, quotaDayStart(now)),
      ),
    );
  return { model: choice.model, used: row?.n ?? 0, limit, stopAt: Math.floor(limit * PLATFORM_STOP_AT) };
}

const ORGANIZATION_BUSY = "We're getting a lot of messages today. Please contact the business directly.";
const PLATFORM_BUSY = "The assistant is busy right now. Please contact the business directly.";

/** Should a new customer turn be accepted? Null means yes. */
export async function checkNewTurn(organizationId: string, agentId: string, now: Date = new Date()): Promise<QuotaRefusal | null> {
  const [limits, today, pool, slots] = await Promise.all([getOrganizationLimits(organizationId), usageToday(organizationId, now), platformPool(agentId, now), activeTurnSlots(now)]);
  if (today.runs >= limits.runsPerDay) return { reason: "organization_runs", message: ORGANIZATION_BUSY };
  if (today.ai_calls >= limits.aiCallsPerDay) return { reason: "organization_ai_calls", message: ORGANIZATION_BUSY };
  if (pool && pool.used >= pool.stopAt) return { reason: "platform", message: PLATFORM_BUSY };
  // Every customer turn is a Workflow instance, and the Free plan allows only 100 at once account-wide.
  if (slots >= WORKFLOW_STOP_AT) return { reason: "platform", message: PLATFORM_BUSY };
  return null;
}

/** Called before every model call of a turn; true means the turn must stop (the allowance is well past used). */
export async function callBudgetExhausted(organizationId: string, now: Date = new Date()): Promise<boolean> {
  const [limits, today] = await Promise.all([getOrganizationLimits(organizationId), usageToday(organizationId, now)]);
  return today.ai_calls >= limits.aiCallsPerDay + CALL_GRACE;
}

export type QuotaMeter = { used: number; limit: number; pct: number; state: "ok" | "warn" | "full" };
const meter = (used: number, limit: number): QuotaMeter => {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  return { used, limit, pct, state: pct >= 100 ? "full" : pct >= 80 ? "warn" : "ok" };
};

export type OrganizationQuotaSummary = {
  aiCalls: QuotaMeter;
  runs: QuotaMeter;
  today: DailyCounts;
  limits: OrganizationLimitValues;
  resetsAt: Date;
  /** Customers are being turned away right now (the organization's allowance or the platform pool is spent). */
  closed: QuotaRefusal | null;
};

/** What the owner's Usage page shows. The platform pool is reported only as "closed", never as numbers. */
export async function organizationQuotaSummary(organizationId: string, agentId: string, now: Date = new Date()): Promise<OrganizationQuotaSummary> {
  const [limits, today, closed] = await Promise.all([getOrganizationLimits(organizationId), usageToday(organizationId, now), checkNewTurn(organizationId, agentId, now)]);
  return { aiCalls: meter(today.ai_calls, limits.aiCallsPerDay), runs: meter(today.runs, limits.runsPerDay), today, limits, resetsAt: quotaResetAt(now), closed };
}
