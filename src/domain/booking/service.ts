import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  approvals,
  bookings,
  organizationClosures,
  organizationCustomers,
  organizationHours,
  organizationResources,
  organizationServices,
  type Organization,
} from "@/lib/db/schema";
import { pendingLimitReached } from "@/domain/usage/guards";
import { settingsOf } from "./settings";
import { computeSlots, findSlot, type Slot, type SlotInput } from "./slots";
import { addDays, localDateString, localTimeString, localToUtc } from "./time";

/**
 * Booking logic for one organization. Every function takes the `organization` the caller
 * already authorised (from the signed-in owner, or from the public /o/<slug>
 * URL) and never trusts an id from a model or a request body without checking
 * it belongs to that organization.
 */

export type Fail = { ok: false; code: FailCode; message: string };
export type FailCode =
  | "unknown_service"
  | "invalid_time"
  | "invalid_customer"
  | "too_soon"
  | "too_far"
  | "slot_unavailable"
  | "not_found"
  | "not_allowed"
  | "too_late_to_change"
  // orders
  | "empty_order"
  | "invalid_quantity"
  | "unknown_item"
  | "item_unavailable"
  | "below_minimum"
  | "delivery_unavailable"
  | "address_required"
  | "over_limit"
  | "too_many_pending";

export const fail = (code: FailCode, message: string): Fail => ({ ok: false, code, message });

const ACTIVE = ["pending", "confirmed"] as const;

/* ───────────────────────── small helpers ───────────────────────── */

/** Keeps a leading + and digits; null unless it looks like a phone number (7–15 digits). */
export function normalizePhone(raw: string): string | null {
  const s = raw.trim();
  const digits = s.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return (s.startsWith("+") ? "+" : "") + digits;
}

export const bookingRef = (id: string) => id.slice(0, 8).toUpperCase();

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

export type BookingSummary = {
  id: string;
  ref: string;
  status: "pending" | "confirmed" | "cancelled" | "completed" | "no_show";
  service: string;
  date: string;
  time: string;
  startsAt: Date;
  endsAt: Date;
};

type BookingRow = typeof bookings.$inferSelect;

function summarize(organization: Organization, b: BookingRow, service: string): BookingSummary {
  return {
    id: b.id,
    ref: bookingRef(b.id),
    status: b.status,
    service,
    date: localDateString(b.startsAt, organization.timezone),
    time: localTimeString(b.startsAt, organization.timezone),
    startsAt: b.startsAt,
    endsAt: b.endsAt,
  };
}

/* ───────────────────────── availability ───────────────────────── */

export async function listActiveServices(organizationId: string) {
  return db
    .select({
      id: organizationServices.id,
      name: organizationServices.name,
      description: organizationServices.description,
      durationMin: organizationServices.durationMin,
      priceMinor: organizationServices.priceMinor,
    })
    .from(organizationServices)
    .where(and(eq(organizationServices.organizationId, organizationId), eq(organizationServices.active, true)))
    .orderBy(organizationServices.name);
}

async function getService(organizationId: string, serviceId: string) {
  const [s] = await db
    .select()
    .from(organizationServices)
    .where(and(eq(organizationServices.organizationId, organizationId), eq(organizationServices.id, serviceId), eq(organizationServices.active, true)))
    .limit(1);
  return s;
}

/** Loads everything slot computation needs for a window; `ignoreBookingId` frees that booking's own time. */
async function loadSlotInput(
  organization: Organization,
  durationMin: number,
  fromDate: string,
  days: number,
  now: Date,
  ignoreBookingId?: string,
): Promise<SlotInput> {
  const s = settingsOf(organization);
  const lo = new Date(Date.parse(`${addDays(fromDate, -1)}T00:00:00Z`));
  const hi = new Date(Date.parse(`${addDays(fromDate, days + 1)}T00:00:00Z`));
  const [hours, closures, resources, busy] = await Promise.all([
    db.select().from(organizationHours).where(eq(organizationHours.organizationId, organization.id)),
    db
      .select()
      .from(organizationClosures)
      .where(and(eq(organizationClosures.organizationId, organization.id), sql`${organizationClosures.endsOn} >= ${fromDate}`, sql`${organizationClosures.startsOn} <= ${addDays(fromDate, days)}`)),
    db.select().from(organizationResources).where(and(eq(organizationResources.organizationId, organization.id), eq(organizationResources.active, true))).orderBy(organizationResources.name),
    db
      .select({ id: bookings.id, resourceId: bookings.resourceId, startsAt: bookings.startsAt, endsAt: bookings.endsAt })
      .from(bookings)
      .where(and(eq(bookings.organizationId, organization.id), inArray(bookings.status, [...ACTIVE]), lt(bookings.startsAt, hi), gt(bookings.endsAt, lo))),
  ]);
  return {
    timezone: organization.timezone,
    hours: hours.map((h) => ({ weekday: h.weekday, opensAt: h.opensAt, closesAt: h.closesAt })),
    closures: closures.map((c) => ({ startsOn: c.startsOn, endsOn: c.endsOn })),
    resourceIds: resources.map((r) => r.id),
    busy: busy.filter((b) => b.id !== ignoreBookingId),
    durationMin,
    stepMin: s.slot_step_min,
    earliest: new Date(now.getTime() + s.min_notice_minutes * 60_000),
    fromDate,
    days,
  };
}

export type SlotView = { date: string; time: string };

export async function getAvailability(
  organization: Organization,
  serviceId: string,
  fromDate: string,
  days = 1,
  now = new Date(),
): Promise<
  | { ok: true; service: { id: string; name: string; durationMin: number }; slots: SlotView[] }
  | Fail
> {
  const service = await getService(organization.id, serviceId);
  if (!service) return fail("unknown_service", "That service doesn't exist. Call list_services for the valid ids.");
  if (localToUtc(fromDate, "00:00", organization.timezone) === null && !/^\d{4}-\d{2}-\d{2}$/.test(fromDate))
    return fail("invalid_time", "Dates must look like YYYY-MM-DD.");
  const s = settingsOf(organization);
  const today = localDateString(now, organization.timezone);
  if (fromDate < today) fromDate = today;
  if (fromDate > addDays(today, s.horizon_days)) return fail("too_far", `Bookings open up to ${s.horizon_days} days ahead.`);
  const span = Math.max(1, Math.min(days, 14));
  const input = await loadSlotInput(organization, service.durationMin, fromDate, span, now);
  const slots: Slot[] = computeSlots(input);
  return {
    ok: true,
    service: { id: service.id, name: service.name, durationMin: service.durationMin },
    slots: slots.map((x) => ({ date: x.date, time: x.time })),
  };
}

/* ───────────────────────── customers ───────────────────────── */

export async function upsertCustomer(organizationId: string, name: string, phone: string) {
  const [existing] = await db
    .select()
    .from(organizationCustomers)
    .where(and(eq(organizationCustomers.organizationId, organizationId), eq(organizationCustomers.phone, phone)))
    .limit(1);
  if (existing) return existing;
  const [created] = await db.insert(organizationCustomers).values({ organizationId, name, phone }).returning();
  return created;
}

export function validateCustomer(name: string, phone: string): { name: string; phone: string } | Fail {
  const n = name.trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 80) return fail("invalid_customer", "Please give the customer's name.");
  const p = normalizePhone(phone);
  if (!p) return fail("invalid_customer", "Please give a valid phone number (7–15 digits).");
  return { name: n, phone: p };
}

/* ───────────────────────── create ───────────────────────── */

export type CreateBookingInput = {
  serviceId: string;
  date: string;
  time: string;
  customerName: string;
  customerPhone: string;
  notes?: string;
  idempotencyKey?: string;
  conversationId?: string;
  agentRunId?: string;
};

export async function createBooking(
  organization: Organization,
  input: CreateBookingInput,
  now = new Date(),
): Promise<
  | { ok: true; booking: BookingSummary; duplicate: boolean; needsApproval: boolean }
  | (Fail & { alternatives?: SlotView[] })
> {
  const service = await getService(organization.id, input.serviceId);
  if (!service) return fail("unknown_service", "That service doesn't exist. Call list_services for the valid ids.");
  const customer = validateCustomer(input.customerName, input.customerPhone);
  if ("ok" in customer) return customer;

  if (input.idempotencyKey) {
    const [dup] = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.organizationId, organization.id), eq(bookings.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (dup) return { ok: true, booking: summarize(organization, dup, service.name), duplicate: true, needsApproval: dup.status === "pending" };
  }

  const start = localToUtc(input.date, input.time, organization.timezone);
  if (!start) return fail("invalid_time", "That date or time isn't valid (use YYYY-MM-DD and HH:mm).");
  const s = settingsOf(organization);
  if (start.getTime() < now.getTime() + s.min_notice_minutes * 60_000)
    return fail("too_soon", `Bookings need at least ${s.min_notice_minutes} minutes' notice.`);
  if (input.date > addDays(localDateString(now, organization.timezone), s.horizon_days))
    return fail("too_far", `Bookings open up to ${s.horizon_days} days ahead.`);

  const slotInput = await loadSlotInput(organization, service.durationMin, input.date, 1, now);
  const slot = findSlot(slotInput, start);
  if (!slot) {
    const alt = computeSlots({ ...slotInput, days: 3 }).slice(0, 6).map((x) => ({ date: x.date, time: x.time }));
    return { ...fail("slot_unavailable", "That time isn't available."), alternatives: alt };
  }

  // Pending requests each hold a Workflow instance and the owner's attention: cap them per chat and per organization.
  if (s.confirmation_mode !== "auto") {
    const blocked = await pendingLimitReached(organization.id, input.conversationId);
    if (blocked) return fail("too_many_pending", blocked);
  }

  const cust = await upsertCustomer(organization.id, customer.name, customer.phone);
  const status = s.confirmation_mode === "auto" ? "confirmed" : "pending";
  let row: BookingRow;
  try {
    [row] = await db
      .insert(bookings)
      .values({
        organizationId: organization.id,
        serviceId: service.id,
        resourceId: slot.resourceIds[0],
        customerId: cust.id,
        startsAt: slot.start,
        endsAt: slot.end,
        status,
        notes: input.notes?.slice(0, 500) || null,
        conversationId: input.conversationId ?? null,
        agentRunId: input.agentRunId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      })
      .returning();
  } catch (err) {
    if (pgCode(err) === "23P01") {
      // Someone booked the same slot between our check and the insert.
      const alt = computeSlots({ ...(await loadSlotInput(organization, service.durationMin, input.date, 1, now)), days: 3 })
        .slice(0, 6)
        .map((x) => ({ date: x.date, time: x.time }));
      return { ...fail("slot_unavailable", "That time was just taken."), alternatives: alt };
    }
    throw err;
  }

  if (status === "pending") {
    await db.insert(approvals).values({
      organizationId: organization.id,
      userId: null,
      agentRunId: input.agentRunId ?? null,
      agentName: "booking_agent",
      actionType: "confirm_booking",
      title: `Confirm booking: ${service.name} for ${customer.name}`,
      reason: `${localDateString(slot.start, organization.timezone)} ${localTimeString(slot.start, organization.timezone)} · ${customer.phone}`,
      context: { bookingId: row.id },
    });
  }
  return { ok: true, booking: summarize(organization, row, service.name), duplicate: false, needsApproval: status === "pending" };
}

/* ───────────────────────── find / cancel / reschedule ───────────────────────── */

/** A booking the customer can prove is theirs: its reference code plus the phone it was booked with. */
async function findOwnBooking(organization: Organization, ref: string, phone: string) {
  const r = ref.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  const p = normalizePhone(phone);
  if (r.length < 6 || !p) return null;
  const rows = await db
    .select({ booking: bookings, service: organizationServices.name })
    .from(bookings)
    .innerJoin(organizationCustomers, eq(organizationCustomers.id, bookings.customerId))
    .innerJoin(organizationServices, eq(organizationServices.id, bookings.serviceId))
    .where(and(eq(bookings.organizationId, organization.id), sql`${bookings.id}::text like ${r + "%"}`, eq(organizationCustomers.phone, p)))
    .limit(2);
  return rows.length === 1 ? rows[0] : null;
}

const NOT_FOUND = fail("not_found", "I couldn't find a booking with that reference and phone number.");

function withinWindow(organization: Organization, b: BookingRow, now: Date): boolean {
  return b.startsAt.getTime() - now.getTime() < settingsOf(organization).cancellation_window_hours * 3_600_000;
}

async function resolveApprovals(organizationId: string, bookingId: string, status: "approved" | "rejected", feedback: string) {
  await db
    .update(approvals)
    .set({ status, feedback, decidedAt: new Date() })
    .where(
      and(
        eq(approvals.organizationId, organizationId),
        eq(approvals.actionType, "confirm_booking"),
        eq(approvals.status, "pending"),
        sql`${approvals.context}->>'bookingId' = ${bookingId}`,
      ),
    );
}

export async function lookupOwnBooking(organization: Organization, ref: string, phone: string) {
  const found = await findOwnBooking(organization, ref, phone);
  if (!found) return NOT_FOUND;
  return { ok: true as const, booking: summarize(organization, found.booking, found.service) };
}

export async function cancelOwnBooking(organization: Organization, ref: string, phone: string, now = new Date()) {
  const found = await findOwnBooking(organization, ref, phone);
  if (!found) return NOT_FOUND;
  const b = found.booking;
  if (!(ACTIVE as readonly string[]).includes(b.status)) return fail("not_allowed", `That booking is already ${b.status.replace("_", " ")}.`);
  if (withinWindow(organization, b, now))
    return fail("too_late_to_change", `Bookings can't be cancelled within ${settingsOf(organization).cancellation_window_hours} hours of the start. Please contact the business.`);
  const [row] = await db.update(bookings).set({ status: "cancelled", updatedAt: now }).where(and(eq(bookings.id, b.id), eq(bookings.organizationId, organization.id))).returning();
  await resolveApprovals(organization.id, b.id, "rejected", "Cancelled by the customer");
  return { ok: true as const, booking: summarize(organization, row, found.service) };
}

export async function rescheduleOwnBooking(
  organization: Organization,
  ref: string,
  phone: string,
  date: string,
  time: string,
  now = new Date(),
): Promise<{ ok: true; booking: BookingSummary; needsApproval: boolean } | (Fail & { alternatives?: SlotView[] })> {
  const found = await findOwnBooking(organization, ref, phone);
  if (!found) return NOT_FOUND;
  const b = found.booking;
  if (!(ACTIVE as readonly string[]).includes(b.status)) return fail("not_allowed", `That booking is already ${b.status.replace("_", " ")}.`);
  if (withinWindow(organization, b, now))
    return fail("too_late_to_change", `Bookings can't be moved within ${settingsOf(organization).cancellation_window_hours} hours of the start. Please contact the business.`);

  const start = localToUtc(date, time, organization.timezone);
  if (!start) return fail("invalid_time", "That date or time isn't valid (use YYYY-MM-DD and HH:mm).");
  const s = settingsOf(organization);
  if (start.getTime() < now.getTime() + s.min_notice_minutes * 60_000) return fail("too_soon", `Bookings need at least ${s.min_notice_minutes} minutes' notice.`);
  if (date > addDays(localDateString(now, organization.timezone), s.horizon_days)) return fail("too_far", `Bookings open up to ${s.horizon_days} days ahead.`);

  const durationMin = Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000);
  const slotInput = await loadSlotInput(organization, durationMin, date, 1, now, b.id);
  const slot = findSlot(slotInput, start);
  if (!slot) {
    const alt = computeSlots({ ...slotInput, days: 3 }).slice(0, 6).map((x) => ({ date: x.date, time: x.time }));
    return { ...fail("slot_unavailable", "That time isn't available."), alternatives: alt };
  }
  const status = s.confirmation_mode === "auto" ? "confirmed" : "pending";
  let row: BookingRow;
  try {
    [row] = await db
      .update(bookings)
      .set({ startsAt: slot.start, endsAt: slot.end, resourceId: slot.resourceIds.includes(b.resourceId) ? b.resourceId : slot.resourceIds[0], status, updatedAt: now })
      .where(and(eq(bookings.id, b.id), eq(bookings.organizationId, organization.id)))
      .returning();
  } catch (err) {
    if (pgCode(err) === "23P01") return fail("slot_unavailable", "That time was just taken.");
    throw err;
  }
  await resolveApprovals(organization.id, b.id, "rejected", "Superseded by a reschedule");
  if (status === "pending") {
    await db.insert(approvals).values({
      organizationId: organization.id,
      userId: null,
      agentName: "booking_agent",
      actionType: "confirm_booking",
      title: `Confirm moved booking: ${found.service}`,
      reason: `${localDateString(slot.start, organization.timezone)} ${localTimeString(slot.start, organization.timezone)}`,
      context: { bookingId: b.id },
    });
  }
  return { ok: true, booking: summarize(organization, row, found.service), needsApproval: status === "pending" };
}

/** Used by tests and the owner screens. */
export async function getBookingForOrganization(organizationId: string, bookingId: string) {
  const [row] = await db.select().from(bookings).where(and(eq(bookings.organizationId, organizationId), eq(bookings.id, bookingId))).limit(1);
  return row ?? null;
}


