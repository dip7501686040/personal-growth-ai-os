import { createHash } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRuns, approvals, bookings, orders, shopUsageDaily } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { quotaDay } from "@/lib/llm/quota-day";

/**
 * Guards that keep one visitor, or one shop, from using up a free-tier resource that everyone shares.
 * Every number here is a limit on something that, past its free allowance, either stops working or costs money.
 */

/** Customer turns one visitor (a hashed IP) may start in one shop per quota day. Stops a single script from
 *  spending the whole shop allowance (default 150 turns). */
export const MAX_TURNS_PER_VISITOR_PER_DAY = 25;
/** Requests the owner hasn't decided yet, per shop. Each waits on a Workflow instance (the Free plan allows 100 at once, account-wide). */
export const MAX_PENDING_PER_SHOP = 25;
/** … and per chat, so one customer can't fill the owner's inbox. */
export const MAX_PENDING_PER_CONVERSATION = 3;
/** Workflow instances the Free plan allows at once, and how many we let customer turns use (the rest is kept for finishing waiting ones). */
export const WORKFLOW_SLOTS = 100;
export const WORKFLOW_STOP_AT = 80;
/** A turn holds a Workflow instance for at most its approval wait (12 h) plus slack. */
const SLOT_WINDOW_MS = 13 * 3600_000;

/** A stable, non-reversible id for a visitor, so per-visitor counters don't store addresses. */
export function visitorHash(ip: string): string {
  return createHash("sha256").update(`${ip}|${env.CRON_SECRET ?? "dev"}`).digest("hex").slice(0, 16);
}

const visitorMetric = (visitor: string) => `v:${visitor}`;

export async function visitorTurnsToday(shopId: string, visitor: string, now: Date = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: shopUsageDaily.count })
    .from(shopUsageDaily)
    .where(and(eq(shopUsageDaily.shopId, shopId), eq(shopUsageDaily.day, quotaDay(now)), eq(shopUsageDaily.metric, visitorMetric(visitor))))
    .limit(1);
  return Number(row?.n ?? 0);
}

export async function bumpVisitor(shopId: string, visitor: string, now: Date = new Date()): Promise<void> {
  try {
    await db
      .insert(shopUsageDaily)
      .values({ shopId, day: quotaDay(now), metric: visitorMetric(visitor), count: 1 })
      .onConflictDoUpdate({
        target: [shopUsageDaily.shopId, shopUsageDaily.day, shopUsageDaily.metric],
        set: { count: sql`${shopUsageDaily.count} + 1` },
      });
  } catch {
    /* counting must never break a chat */
  }
}

/** Customer turns currently holding (or about to hold) a Workflow instance, across all shops. */
export async function activeTurnSlots(now: Date = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(agentRuns)
    .where(
      and(
        sql`${agentRuns.shopId} is not null`,
        inArray(agentRuns.status, ["running", "waiting_for_approval"]),
        gte(agentRuns.createdAt, new Date(now.getTime() - SLOT_WINDOW_MS)),
      ),
    );
  return row?.n ?? 0;
}

/** Requests waiting for the owner in this shop (bookings and orders alike). */
export async function pendingForShop(shopId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(approvals)
    .where(and(eq(approvals.shopId, shopId), eq(approvals.status, "pending")));
  return row?.n ?? 0;
}

/** Requests from this chat that are still waiting for the owner. */
export async function pendingForConversation(shopId: string, conversationId: string): Promise<number> {
  const [b] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.conversationId, conversationId), eq(bookings.status, "pending")));
  const [o] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.conversationId, conversationId), eq(orders.status, "pending")));
  return (b?.n ?? 0) + (o?.n ?? 0);
}

/** Why a new booking/order must wait, or null. Callers return it to the model as a tool failure. */
export async function pendingLimitReached(shopId: string, conversationId: string | null | undefined): Promise<string | null> {
  if (conversationId && (await pendingForConversation(shopId, conversationId)) >= MAX_PENDING_PER_CONVERSATION)
    return "You already have requests waiting for the shop to confirm. Please wait for the shop's reply before sending another.";
  if ((await pendingForShop(shopId)) >= MAX_PENDING_PER_SHOP)
    return "The shop has many requests waiting right now. Please contact the shop directly.";
  return null;
}
