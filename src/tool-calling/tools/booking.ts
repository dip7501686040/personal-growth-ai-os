import { z } from "zod";
import {
  cancelOwnBooking,
  createBooking,
  getAvailability,
  listActiveServices,
  rescheduleOwnBooking,
  lookupOwnBooking,
} from "@/domain/booking/service";
import { settingsOf } from "@/domain/booking/settings";
import { getWeeklyHours } from "@/domain/booking/manage";
import { WEEKDAY_NAMES } from "@/domain/booking/time";
import type { ToolDef, ToolOutcome } from "./types";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be 24-hour HH:mm");
const text = (max: number) => z.string().trim().min(1).max(max);

const money = (minor: number | null, currency: string) =>
  minor == null ? null : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);

function failure(r: { code: string; message: string; alternatives?: { date: string; time: string }[] }): ToolOutcome {
  return { ok: false, data: { error: r.code, message: r.message, ...(r.alternatives ? { alternatives: r.alternatives } : {}) } };
}

export const getOrganizationInfo: ToolDef<Record<string, never>> = {
  name: "get_organization_info",
  description: "The business's name, opening hours, time zone and booking rules.",
  argsHelp: "{}",
  schema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  async run({ organization, agentId }) {
    const s = settingsOf(organization);
    const rows = await getWeeklyHours(organization.id);
    const hours: Record<string, string[]> = {};
    for (const r of rows) (hours[WEEKDAY_NAMES[r.weekday]] ??= []).push(`${r.opensAt.slice(0, 5)}-${r.closesAt.slice(0, 5)}`);
    const common = { name: organization.name, timezone: organization.timezone, currency: organization.currency, opening_hours: Object.keys(hours).length ? hours : "not set" };
    if (agentId === "order_agent")
      return {
        ok: true,
        data: {
          ...common,
          delivery: s.accepts_delivery ? "available (customer gives an address)" : "not available — pickup only",
          minimum_order: s.minimum_order_amount > 0 ? `${s.minimum_order_amount} ${organization.currency}` : "none",
          orders_are: "sent to the business owner, who accepts or rejects them",
        },
      };
    return {
      ok: true,
      data: {
        ...common,
        cancellation_window_hours: s.cancellation_window_hours,
        bookings_confirmed_by: s.confirmation_mode === "owner" ? "the business owner (after the customer asks)" : "automatically",
      },
    };
  },
};

export const listServices: ToolDef<Record<string, never>> = {
  name: "list_services",
  description: "The services that can be booked, with ids, duration and price.",
  argsHelp: "{}",
  schema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  async run({ organization }) {
    const rows = await listActiveServices(organization.id);
    return {
      ok: true,
      data: {
        services: rows.map((r) => ({
          service_id: r.id,
          name: r.name,
          description: r.description,
          duration_min: r.durationMin,
          price: money(r.priceMinor, organization.currency),
        })),
      },
    };
  },
};

const availabilityArgs = z.object({ service_id: text(60), date, days: z.number().int().min(1).max(7).optional() }).strict();
export const checkAvailability: ToolDef<z.infer<typeof availabilityArgs>> = {
  name: "check_availability",
  description: "Free start times for a service from a date, for up to 7 days.",
  argsHelp: '{"service_id": string, "date": "YYYY-MM-DD", "days"?: 1-7}',
  schema: availabilityArgs,
  async run({ organization, now }, a) {
    const r = await getAvailability(organization, a.service_id, a.date, a.days ?? 1, now);
    if (!r.ok) return failure(r);
    const by: Record<string, string[]> = {};
    for (const s of r.slots) (by[s.date] ??= []).push(s.time);
    const trimmed = Object.fromEntries(Object.entries(by).slice(0, 5).map(([d, t]) => [d, t.slice(0, 12)]));
    return { ok: true, data: { service: r.service.name, duration_min: r.service.durationMin, free_start_times: trimmed, note: Object.keys(trimmed).length ? undefined : "no free times in that range" } };
  },
};

const createArgs = z
  .object({ service_id: text(60), date, time, customer_name: text(80), customer_phone: text(24), notes: z.string().trim().max(300).optional() })
  .strict();
export const createBookingTool: ToolDef<z.infer<typeof createArgs>> = {
  name: "create_booking",
  description: "Books a time. Only call after the customer has confirmed every detail.",
  argsHelp: '{"service_id": string, "date": "YYYY-MM-DD", "time": "HH:mm", "customer_name": string, "customer_phone": string, "notes"?: string}',
  schema: createArgs,
  async run(ctx, a) {
    const r = await createBooking(
      ctx.organization,
      { serviceId: a.service_id, date: a.date, time: a.time, customerName: a.customer_name, customerPhone: a.customer_phone, notes: a.notes, idempotencyKey: ctx.idempotencyKey, conversationId: ctx.conversationId, agentRunId: ctx.runId },
      ctx.now,
    );
    if (!r.ok) return failure(r);
    return {
      ok: true,
      effect: "booking_created",
      needsApproval: r.needsApproval,
      data: {
        reference: r.booking.ref,
        status: r.booking.status,
        service: r.booking.service,
        date: r.booking.date,
        time: r.booking.time,
        needs_owner_approval: r.needsApproval,
        already_existed: r.duplicate || undefined,
      },
    };
  },
};

const lookupArgs = z.object({ reference: text(16), phone: text(24) }).strict();
export const lookupBookingTool: ToolDef<z.infer<typeof lookupArgs>> = {
  name: "lookup_booking",
  description: "Status of a booking. Needs its reference code and the phone number it was booked with.",
  argsHelp: '{"reference": string, "phone": string}',
  schema: lookupArgs,
  async run({ organization }, a) {
    const r = await lookupOwnBooking(organization, a.reference, a.phone);
    if (!r.ok) return failure(r);
    return { ok: true, effect: "booking_status", data: { reference: r.booking.ref, status: r.booking.status, service: r.booking.service, date: r.booking.date, time: r.booking.time } };
  },
};

const rescheduleArgs = z.object({ reference: text(16), phone: text(24), new_date: date, new_time: time }).strict();
export const rescheduleBookingTool: ToolDef<z.infer<typeof rescheduleArgs>> = {
  name: "reschedule_booking",
  description: "Moves a booking. Needs its reference code and the phone number it was booked with.",
  argsHelp: '{"reference": string, "phone": string, "new_date": "YYYY-MM-DD", "new_time": "HH:mm"}',
  schema: rescheduleArgs,
  async run(ctx, a) {
    const r = await rescheduleOwnBooking(ctx.organization, a.reference, a.phone, a.new_date, a.new_time, ctx.now);
    if (!r.ok) return failure(r);
    return { ok: true, effect: "booking_rescheduled", needsApproval: r.needsApproval, data: { reference: r.booking.ref, status: r.booking.status, date: r.booking.date, time: r.booking.time, needs_owner_approval: r.needsApproval } };
  },
};

const cancelArgs = z.object({ reference: text(16), phone: text(24) }).strict();
export const cancelBookingTool: ToolDef<z.infer<typeof cancelArgs>> = {
  name: "cancel_booking",
  description: "Cancels a booking. Needs its reference code and the phone number it was booked with.",
  argsHelp: '{"reference": string, "phone": string}',
  schema: cancelArgs,
  async run(ctx, a) {
    const r = await cancelOwnBooking(ctx.organization, a.reference, a.phone, ctx.now);
    if (!r.ok) return failure(r);
    return { ok: true, effect: "booking_cancelled", data: { reference: r.booking.ref, status: r.booking.status } };
  },
};


