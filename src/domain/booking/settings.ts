import { z } from "zod";
import type { Shop } from "@/lib/db/schema";

/** Per-shop options, stored in shops.settings (jsonb). Unknown/invalid values fall back to defaults. */
export const shopSettingsSchema = z.object({
  greeting: z.string().trim().max(300).optional(),
  /** "owner": a new booking waits for the owner to approve it. "auto": confirmed immediately. */
  confirmation_mode: z.enum(["owner", "auto"]).default("owner"),
  /** Customers can't cancel or move a booking closer than this to its start. */
  cancellation_window_hours: z.number().int().min(0).max(168).default(2),
  slot_step_min: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(30),
  min_notice_minutes: z.number().int().min(0).max(10080).default(60),
  horizon_days: z.number().int().min(1).max(180).default(60),
  /** Customer messages the agent will answer per rolling 24h — protects the model budget. */
  /** Order agent: does the shop deliver, or is it pickup only? */
  accepts_delivery: z.boolean().default(false),
  /** Order agent: smallest order total, in whole currency units (0 = none). */
  minimum_order_amount: z.number().min(0).max(1_000_000).default(0),
  daily_run_cap: z.number().int().min(1).max(5000).default(150),
});

export type ShopSettings = z.infer<typeof shopSettingsSchema>;

export function parseShopSettings(raw: unknown): ShopSettings {
  const parsed = shopSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : shopSettingsSchema.parse({});
}

export function settingsOf(shop: Pick<Shop, "settings">): ShopSettings {
  return parseShopSettings(shop.settings);
}
