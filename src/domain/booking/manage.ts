import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { notifyConversation } from "@/execution-plane/graph/dispatch";
import { db } from "@/lib/db";
import {
  agentRuns,
  approvals,
  bookings,
  messages,
  shopClosures,
  shopHours,
  shopServices,
  shops,
  type Shop,
} from "@/lib/db/schema";
import { bookingRef } from "./service";
import { parseShopSettings, shopSettingsSchema } from "./settings";
import { hhmmToMinutes, isValidTimeZone, localDateString, localTimeString } from "./time";

/** Owner-side management of one shop. The caller passes a `shop` it already authorised. */

export type OwnerDecision = "approve" | "reject" | "cancel" | "complete" | "no_show";

const TRANSITIONS: Record<OwnerDecision, { from: string[]; to: "confirmed" | "cancelled" | "completed" | "no_show" }> = {
  approve: { from: ["pending"], to: "confirmed" },
  reject: { from: ["pending"], to: "cancelled" },
  cancel: { from: ["pending", "confirmed"], to: "cancelled" },
  complete: { from: ["confirmed"], to: "completed" },
  no_show: { from: ["confirmed"], to: "no_show" },
};

/** Applies the owner's decision, closes the matching approval and tells the customer in their chat. */
export async function decideBooking(
  shop: Shop,
  bookingId: string,
  decision: OwnerDecision,
  opts: { timedOut?: boolean } = {},
): Promise<{ ok: true; runId: string | null } | { ok: false; message: string }> {
  const t = TRANSITIONS[decision];
  const [b] = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.shopId, shop.id), eq(bookings.id, bookingId)))
    .limit(1);
  if (!b) return { ok: false, message: "Booking not found." };
  if (!t.from.includes(b.status)) return { ok: false, message: `A ${b.status.replace("_", " ")} booking can't be ${decision === "approve" ? "approved" : decision + "led"}.` };

  await db.update(bookings).set({ status: t.to, updatedAt: new Date() }).where(and(eq(bookings.id, b.id), eq(bookings.shopId, shop.id)));
  if (b.status === "pending") {
    await db
      .update(approvals)
      .set({ status: decision === "approve" ? "approved" : "rejected", decidedAt: new Date(), feedback: `Owner: ${decision}` })
      .where(
        and(
          eq(approvals.shopId, shop.id),
          eq(approvals.actionType, "confirm_booking"),
          eq(approvals.status, "pending"),
          sql`${approvals.context}->>'bookingId' = ${b.id}`,
        ),
      );
    // The run that asked for approval is finished once the owner has decided.
    if (b.agentRunId)
      await db
        .update(agentRuns)
        .set({ status: "completed", finishedAt: new Date() })
        .where(and(eq(agentRuns.id, b.agentRunId), eq(agentRuns.shopId, shop.id), eq(agentRuns.status, "waiting_for_approval")));
  }

  if (b.conversationId && (decision === "approve" || decision === "reject" || decision === "cancel")) {
    const when = `${localDateString(b.startsAt, shop.timezone)} at ${localTimeString(b.startsAt, shop.timezone)}`;
    const text =
      decision === "approve"
        ? `Good news — ${shop.name} confirmed your booking on ${when}. Reference ${bookingRef(b.id)}.`
        : opts.timedOut
          ? `Sorry — ${shop.name} didn't get back to you about your booking on ${when} (reference ${bookingRef(b.id)}), so it hasn't been confirmed. Please message us to find another time.`
          : `Sorry — ${shop.name} couldn't accept your booking on ${when} (reference ${bookingRef(b.id)}). Please message us to find another time.`;
    await db.insert(messages).values({ shopId: shop.id, conversationId: b.conversationId, role: "owner", content: text });
    await notifyConversation(b.conversationId);
  }
  return { ok: true, runId: b.agentRunId ?? null };
}

/* ───────────────────────── services ───────────────────────── */

export const serviceInputSchema = z.object({
  name: z.string().trim().min(2, "Give the service a name.").max(80),
  description: z.string().trim().max(300).optional(),
  durationMin: z.number().int().min(5, "At least 5 minutes.").max(720, "At most 12 hours."),
  /** Whole currency units in the form; stored as minor units. */
  price: z.number().min(0).max(1_000_000).optional(),
});

export async function saveService(shop: Shop, input: z.infer<typeof serviceInputSchema>, serviceId?: string) {
  const values = {
    name: input.name,
    description: input.description || null,
    durationMin: input.durationMin,
    priceMinor: input.price == null ? null : Math.round(input.price * 100),
  };
  if (serviceId) {
    await db.update(shopServices).set(values).where(and(eq(shopServices.id, serviceId), eq(shopServices.shopId, shop.id)));
    return serviceId;
  }
  const [row] = await db.insert(shopServices).values({ shopId: shop.id, ...values }).returning({ id: shopServices.id });
  return row.id;
}

export async function setServiceActive(shop: Shop, serviceId: string, active: boolean) {
  await db.update(shopServices).set({ active }).where(and(eq(shopServices.id, serviceId), eq(shopServices.shopId, shop.id)));
}

export async function listAllServices(shopId: string) {
  return db.select().from(shopServices).where(eq(shopServices.shopId, shopId)).orderBy(desc(shopServices.active), shopServices.name);
}

/* ───────────────────────── hours + closures ───────────────────────── */

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:mm.");
export const hoursSchema = z
  .array(z.object({ weekday: z.number().int().min(0).max(6), opensAt: hhmm, closesAt: hhmm }))
  .max(28)
  .superRefine((rows, ctx) => {
    for (const r of rows) if (hhmmToMinutes(r.opensAt) >= hhmmToMinutes(r.closesAt)) ctx.addIssue({ code: "custom", message: "Opening time must be before closing time." });
    for (let d = 0; d < 7; d++) {
      const day = rows.filter((r) => r.weekday === d).sort((a, b) => hhmmToMinutes(a.opensAt) - hhmmToMinutes(b.opensAt));
      for (let i = 1; i < day.length; i++)
        if (hhmmToMinutes(day[i].opensAt) < hhmmToMinutes(day[i - 1].closesAt)) ctx.addIssue({ code: "custom", message: "Opening periods on the same day can't overlap." });
    }
  });

/** Replaces the whole weekly schedule. */
export async function setWeeklyHours(shop: Shop, rows: z.infer<typeof hoursSchema>) {
  const valid = hoursSchema.parse(rows);
  await db.transaction(async (tx) => {
    await tx.delete(shopHours).where(eq(shopHours.shopId, shop.id));
    if (valid.length) await tx.insert(shopHours).values(valid.map((r) => ({ shopId: shop.id, ...r })));
  });
}

export async function getWeeklyHours(shopId: string) {
  return db.select().from(shopHours).where(eq(shopHours.shopId, shopId)).orderBy(shopHours.weekday, shopHours.opensAt);
}

export async function addClosure(shop: Shop, startsOn: string, endsOn: string, reason?: string) {
  z.object({ a: z.iso.date(), b: z.iso.date() }).parse({ a: startsOn, b: endsOn });
  if (endsOn < startsOn) throw new Error("The end date is before the start date.");
  await db.insert(shopClosures).values({ shopId: shop.id, startsOn, endsOn, reason: reason?.slice(0, 120) || null });
}

export async function removeClosure(shop: Shop, closureId: string) {
  await db.delete(shopClosures).where(and(eq(shopClosures.id, closureId), eq(shopClosures.shopId, shop.id)));
}

export async function listClosures(shopId: string) {
  return db.select().from(shopClosures).where(eq(shopClosures.shopId, shopId)).orderBy(shopClosures.startsOn);
}

/* ───────────────────────── shop settings ───────────────────────── */

export async function updateShopSettings(
  shop: Shop,
  patch: { name?: string; timezone?: string; settings?: Partial<z.infer<typeof shopSettingsSchema>> },
) {
  const next = patch.settings ? shopSettingsSchema.parse({ ...parseShopSettings(shop.settings), ...patch.settings }) : undefined;
  if (patch.timezone && !isValidTimeZone(patch.timezone)) throw new Error("Unknown time zone.");
  await db
    .update(shops)
    .set({
      ...(patch.name ? { name: patch.name.trim().slice(0, 80) } : {}),
      ...(patch.timezone ? { timezone: patch.timezone } : {}),
      ...(next ? { settings: next } : {}),
      updatedAt: new Date(),
    })
    .where(eq(shops.id, shop.id));
}
