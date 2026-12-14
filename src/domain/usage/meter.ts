import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizationUsageDaily } from "@/lib/db/schema";
import { addDays } from "@/domain/booking/time";
import { quotaDay } from "@/lib/llm/quota-day";

/** What is counted per organization, per quota day. */
export const METRICS = [
  "messages", // customer messages accepted
  "runs", // agent turns started
  "ai_calls", // model calls made (what the free tier counts)
  "input_tokens",
  "output_tokens",
  "streams", // live-update streams opened
  "blocked", // requests refused by a rate limit
  "refused", // customer messages refused because the organization or the platform was out of quota
  "failed_runs",
  "model_fallbacks", // calls answered by a fallback model
] as const;
export type Metric = (typeof METRICS)[number];

/**
 * Adds to an organization's counters for today. Metering must never break a customer's chat, so a failure is
 * swallowed (and logged).
 */
export async function bump(organizationId: string, counts: Partial<Record<Metric, number>>, now: Date = new Date()): Promise<void> {
  const rows = Object.entries(counts).filter(([, n]) => n && n > 0);
  if (rows.length === 0) return;
  const day = quotaDay(now);
  try {
    await db
      .insert(organizationUsageDaily)
      .values(rows.map(([metric, count]) => ({ organizationId, day, metric, count: Math.round(count as number) })))
      .onConflictDoUpdate({
        target: [organizationUsageDaily.organizationId, organizationUsageDaily.day, organizationUsageDaily.metric],
        set: { count: sql`${organizationUsageDaily.count} + excluded.count` },
      });
  } catch (e) {
    console.error("[usage] could not record", rows.map(([m]) => m).join(","), e instanceof Error ? e.message : e);
  }
}

export type DailyCounts = Record<Metric, number>;
const zero = (): DailyCounts => Object.fromEntries(METRICS.map((m) => [m, 0])) as DailyCounts;

/** Today's counters for one organization. */
export async function usageToday(organizationId: string, now: Date = new Date()): Promise<DailyCounts> {
  const rows = await db
    .select({ metric: organizationUsageDaily.metric, count: organizationUsageDaily.count })
    .from(organizationUsageDaily)
    .where(and(eq(organizationUsageDaily.organizationId, organizationId), eq(organizationUsageDaily.day, quotaDay(now))));
  const out = zero();
  for (const r of rows) if ((METRICS as readonly string[]).includes(r.metric)) out[r.metric as Metric] = Number(r.count);
  return out;
}

/** The last `days` quota days (oldest first, today last), including days with no activity. */
export async function usageHistory(organizationId: string, days: number, now: Date = new Date()): Promise<{ day: string; counts: DailyCounts }[]> {
  const today = quotaDay(now);
  const from = addDays(today, -(days - 1));
  const rows = await db
    .select({ day: organizationUsageDaily.day, metric: organizationUsageDaily.metric, count: organizationUsageDaily.count })
    .from(organizationUsageDaily)
    .where(and(eq(organizationUsageDaily.organizationId, organizationId), gte(organizationUsageDaily.day, from)));
  const byDay = new Map<string, DailyCounts>();
  for (let i = 0; i < days; i++) byDay.set(addDays(from, i), zero());
  for (const r of rows) {
    const d = byDay.get(String(r.day));
    if (d && (METRICS as readonly string[]).includes(r.metric)) d[r.metric as Metric] = Number(r.count);
  }
  return [...byDay.entries()].map(([day, counts]) => ({ day, counts }));
}

/** Today's total for one metric across several organizations (the admin overview). */
export async function usageTodayForOrganizations(organizationIds: string[], metric: Metric, now: Date = new Date()): Promise<Map<string, number>> {
  if (organizationIds.length === 0) return new Map();
  const rows = await db
    .select({ organizationId: organizationUsageDaily.organizationId, count: organizationUsageDaily.count })
    .from(organizationUsageDaily)
    .where(and(inArray(organizationUsageDaily.organizationId, organizationIds), eq(organizationUsageDaily.day, quotaDay(now)), eq(organizationUsageDaily.metric, metric)));
  return new Map(rows.map((r) => [r.organizationId, Number(r.count)]));
}
