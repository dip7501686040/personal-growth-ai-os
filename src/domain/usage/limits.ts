import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shopLimits } from "@/lib/db/schema";

/** Allowances for a shop with no `shop_limits` row. One customer turn is about 6 model calls. */
export const DEFAULT_LIMITS = { aiCallsPerDay: 100, runsPerDay: 150 } as const;

export type ShopLimitValues = { aiCallsPerDay: number; runsPerDay: number };

export async function getShopLimits(shopId: string): Promise<ShopLimitValues> {
  const [row] = await db.select().from(shopLimits).where(eq(shopLimits.shopId, shopId)).limit(1);
  return row ? { aiCallsPerDay: row.aiCallsPerDay, runsPerDay: row.runsPerDay } : { ...DEFAULT_LIMITS };
}

export async function setShopLimits(shopId: string, values: ShopLimitValues): Promise<void> {
  await db
    .insert(shopLimits)
    .values({ shopId, ...values })
    .onConflictDoUpdate({ target: shopLimits.shopId, set: { ...values, updatedAt: new Date() } });
}
