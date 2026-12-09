import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { aiUsage } from "@/lib/db/schema";
import { isDemoUserId } from "@/lib/demo";
import { env } from "@/lib/env";
import { LlmError, type LlmProviderName } from "./types";

/**
 * Spend guard for the public demo account.
 *
 * "Try the demo" hands anyone a real session, and agent runs bill the owner's
 * provider keys — so the demo account gets a hard cap on *paid* LLM calls
 * (cache hits are free and don't count) over a rolling 24h window. It's one
 * shared account, so the cap is global across all demo visitors.
 *
 * The count comes from `ai_usage`, which the demo reset deliberately does NOT
 * wipe (it clears agent_runs, which would let a visitor reset the meter just by
 * logging out). Real accounts are never limited.
 */
export const DEMO_LLM_CALLS_PER_DAY = env.DEMO_LLM_CALLS_PER_DAY ?? 20;

const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Calls reserved but not yet written to ai_usage (this server instance). Keeps
 *  a burst of parallel requests from all passing the count check at once. */
let inflight = 0;

async function paidCallsInWindow(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, userId),
        eq(aiUsage.cached, false),
        gte(aiUsage.createdAt, new Date(Date.now() - WINDOW_MS)),
      ),
    );
  return row?.n ?? 0;
}

/** True when `userId` is the demo account and has used up its LLM budget. */
export async function demoBudgetExhausted(userId: string): Promise<boolean> {
  if (!(await isDemoUserId(userId))) return false;
  return (await paidCallsInWindow(userId)) + inflight >= DEMO_LLM_CALLS_PER_DAY;
}

/**
 * Reserve one paid LLM call. Returns a `release()` to call when the call
 * finishes (success or failure). A no-op for real accounts; throws a 429
 * `LlmError` for the demo account once its budget is spent.
 */
export async function reserveDemoLlmCall(
  userId: string,
  provider: LlmProviderName,
): Promise<() => void> {
  if (!(await isDemoUserId(userId))) return () => {};
  if ((await paidCallsInWindow(userId)) + inflight >= DEMO_LLM_CALLS_PER_DAY) {
    throw new LlmError(
      `Demo AI limit reached (${DEMO_LLM_CALLS_PER_DAY} calls per 24h) — the demo falls back to rule-based results until it resets.`,
      provider,
      429,
    );
  }
  inflight++;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      inflight--;
    }
  };
}
