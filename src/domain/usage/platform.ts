import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { WORKFLOW_SLOTS, WORKFLOW_STOP_AT, activeTurnSlots } from "./guards";
import { platformPool, type PlatformPool } from "./quota";

/** Free-tier ceilings the platform has to live inside. */
export const FREE_DB_BYTES = 500 * 1024 * 1024;

export type PlatformHealth = {
  pool: PlatformPool | null;
  /** Workflow instances in use out of the Free plan's account-wide limit. */
  slots: { used: number; limit: number; stopAt: number };
  db: { bytes: number; limit: number; pct: number };
};

/** What the admin sees about the shared free tiers (never shown to organization owners). */
export async function platformHealth(agentId = "booking_agent", now: Date = new Date()): Promise<PlatformHealth> {
  const [pool, used, size] = await Promise.all([
    platformPool(agentId, now),
    activeTurnSlots(now),
    db.execute(sql`select pg_database_size(current_database())::bigint as bytes`),
  ]);
  const bytes = Number((size as unknown as { rows?: { bytes: string }[] }).rows?.[0]?.bytes ?? (size as unknown as { bytes: string }[])[0]?.bytes ?? 0);
  return {
    pool,
    slots: { used, limit: WORKFLOW_SLOTS, stopAt: WORKFLOW_STOP_AT },
    db: { bytes, limit: FREE_DB_BYTES, pct: Math.min(100, Math.round((bytes / FREE_DB_BYTES) * 100)) },
  };
}
