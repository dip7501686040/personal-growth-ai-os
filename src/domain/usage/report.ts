import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRuns } from "@/lib/db/schema";
import { addDays } from "@/domain/booking/time";
import { quotaDay } from "@/lib/llm/quota-day";
import { METRICS, usageHistory, type DailyCounts, type Metric } from "./meter";
import { shopQuotaSummary, type ShopQuotaSummary } from "./quota";

export type AgentRunStats = { agentName: string; runs: number; failed: number; waiting: number };

export type ShopUsageReport = {
  summary: ShopQuotaSummary;
  /** Oldest first, today last. */
  week: { day: string; counts: DailyCounts }[];
  /** Totals over the last 30 quota days. */
  month: DailyCounts;
  byAgent: AgentRunStats[];
};

const sumCounts = (rows: { counts: DailyCounts }[]): DailyCounts => {
  const out = Object.fromEntries(METRICS.map((m) => [m, 0])) as DailyCounts;
  for (const r of rows) for (const m of METRICS as readonly Metric[]) out[m] += r.counts[m];
  return out;
};

/** Everything the owner's Usage page shows, for one shop. `agentId` picks which platform pool decides "closed". */
export async function shopUsageReport(shopId: string, agentId: string, now: Date = new Date()): Promise<ShopUsageReport> {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [summary, history, runs] = await Promise.all([
    shopQuotaSummary(shopId, agentId, now),
    usageHistory(shopId, 30, now),
    db
      .select({
        agentName: agentRuns.agentName,
        runs: sql<number>`count(*)::int`,
        failed: sql<number>`count(*) filter (where ${agentRuns.status} = 'failed')::int`,
        waiting: sql<number>`count(*) filter (where ${agentRuns.status} = 'waiting_for_approval')::int`,
      })
      .from(agentRuns)
      .where(and(eq(agentRuns.shopId, shopId), gte(agentRuns.createdAt, since)))
      .groupBy(agentRuns.agentName),
  ]);
  return {
    summary,
    week: history.slice(-7),
    month: sumCounts(history),
    byAgent: runs.map((r) => ({ agentName: r.agentName ?? "unknown", runs: r.runs, failed: r.failed, waiting: r.waiting })),
  };
}

/** "YYYY-MM-DD" of the quota day `n` days before today, for labels. */
export const quotaDayAgo = (n: number, now: Date = new Date()) => addDays(quotaDay(now), -n);
