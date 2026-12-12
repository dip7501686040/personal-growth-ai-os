import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shopAgents, shops, type Shop } from "@/lib/db/schema";
import { settingsOf } from "@/domain/booking/settings";

/** The shop behind a public link, only if it is live and has the booking agent switched on. */
export async function getPublicShop(slug: string): Promise<{ shop: Shop; greeting: string } | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) return null;
  const [row] = await db
    .select({ shop: shops })
    .from(shops)
    .innerJoin(shopAgents, and(eq(shopAgents.shopId, shops.id), eq(shopAgents.agentId, "booking_agent"), eq(shopAgents.enabled, true)))
    .where(and(eq(shops.slug, slug), eq(shops.status, "active")))
    .limit(1);
  if (!row) return null;
  const greeting = settingsOf(row.shop).greeting?.trim() || `Hi! I'm the assistant for ${row.shop.name}. I can answer questions and book an appointment for you.`;
  return { shop: row.shop, greeting };
}
