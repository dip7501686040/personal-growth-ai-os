import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { addDays } from "@/domain/booking/time";
import { quotaDay } from "@/lib/llm/quota-day";

/**
 * Keeps the free Supabase database (500 MB) from filling up. Anyone can start a customer chat, so the tables
 * that grow with chat traffic are trimmed on a schedule. A chat that produced a booking or an order is
 * kept: the owner may still need the conversation behind it.
 */
export const RETENTION = {
  /** Chats with no booking/order, untouched for this long, are deleted with their messages. */
  idleChatDays: 30,
  /** Run log lines. */
  eventDays: 30,
  /** Finished runs (the run page keeps working for recent ones). */
  runDays: 90,
  /** Daily usage counters. */
  usageDays: 120,
  /** Per-visitor counters are only needed for the day they count. */
  visitorDays: 2,
} as const;

export type PurgeResult = { chats: number; events: number; runs: number; usageRows: number };

/** Rows a `delete … returning` removed: postgres.js returns an array, PGlite an object with `rows`. */
const count = (r: unknown) => (Array.isArray(r) ? r.length : ((r as { rows?: unknown[] }).rows?.length ?? 0));

export async function purgeOldData(now: Date = new Date()): Promise<PurgeResult> {
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const today = quotaDay(now);

  const chats = await db.execute(sql`
    delete from conversations c
    where c.updated_at < ${ago(RETENTION.idleChatDays)}
      and not exists (select 1 from bookings b where b.conversation_id = c.id)
      and not exists (select 1 from orders o where o.conversation_id = c.id)
    returning 1`);

  const events = await db.execute(sql`delete from agent_events where organization_id is not null and ts < ${ago(RETENTION.eventDays)} returning 1`);

  // Only finished runs, and never one a booking/order/approval still points at as the thing waiting on the owner.
  const runs = await db.execute(sql`
    delete from agent_runs r
    where r.organization_id is not null
      and r.created_at < ${ago(RETENTION.runDays)}
      and r.status not in ('running', 'waiting_for_approval')
      and not exists (select 1 from approvals a where a.agent_run_id = r.id and a.status = 'pending')
    returning 1`);

  const usage = await db.execute(sql`
    delete from organization_usage_daily
    where (metric like 'v:%' and day < ${addDays(today, -RETENTION.visitorDays)})
       or (metric not like 'v:%' and day < ${addDays(today, -RETENTION.usageDays)})
    returning 1`);

  return { chats: count(chats), events: count(events), runs: count(runs), usageRows: count(usage) };
}
