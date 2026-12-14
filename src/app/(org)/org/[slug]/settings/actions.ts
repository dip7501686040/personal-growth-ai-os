"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireOrganizationAccess } from "@/lib/access";
import {
  addClosure,
  decideBooking,
  removeClosure,
  saveService,
  serviceInputSchema,
  setServiceActive,
  setWeeklyHours,
  updateOrganizationSettings,
} from "@/domain/booking/manage";
import { catalogInputSchema, decideOrder, saveCatalogItem, setItemAvailable } from "@/domain/orders/manage";
import { notifyOwnerDecision } from "@/execution-plane/graph/dispatch";
import { isValidTimeZone } from "@/domain/booking/time";

/**
 * Owner actions. Server actions can be called directly, so each one resolves the
 * organization from the slug through requireOrganizationAccess() (admin or a member of that organization)
 * and never trusts an id for another organization: every domain function filters by organization.id.
 */

export type FormState = { ok: boolean; message: string } | null;
const done = (message: string): FormState => ({ ok: true, message });
const problem = (message: string): FormState => ({ ok: false, message });

async function manager(formData: FormData) {
  const slug = String(formData.get("slug") ?? "");
  const { access, organization, membership } = await requireOrganizationAccess(slug);
  // Staff can handle bookings; the organization's setup is for owners (and the platform admin).
  if (access.role !== "admin" && membership?.role !== "owner") notFound();
  return { organization, slug };
}

const messageOf = (e: unknown) => (e instanceof z.ZodError ? (e.issues[0]?.message ?? "Check the form.") : e instanceof Error ? e.message : "Something went wrong.");
const num = (v: FormDataEntryValue | null) => (v === null || String(v).trim() === "" ? undefined : Number(v));

export async function saveSettingsAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  try {
    const name = String(fd.get("name") ?? "").trim();
    const timezone = String(fd.get("timezone") ?? "").trim();
    if (name.length < 2) return problem("Enter the organization's name.");
    if (!isValidTimeZone(timezone)) return problem("Unknown time zone. Use a name like Asia/Kolkata.");
    await updateOrganizationSettings(organization, {
      name,
      timezone,
      settings: {
        greeting: String(fd.get("greeting") ?? "").trim() || undefined,
        ...(fd.get("has_booking") === "1" ? { confirmation_mode: fd.get("confirmation_mode") === "auto" ? ("auto" as const) : ("owner" as const) } : {}),
        ...(fd.get("has_booking") === "1" ? { cancellation_window_hours: num(fd.get("cancellation_window_hours")) ?? 2 } : {}),
        ...(fd.get("has_orders") === "1"
          ? { accepts_delivery: fd.get("accepts_delivery") === "yes", minimum_order_amount: num(fd.get("minimum_order_amount")) ?? 0 }
          : {}),
      },
    });
    revalidatePath(`/org/${slug}`, "layout");
    return done("Saved.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function saveServiceAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  try {
    const input = serviceInputSchema.parse({
      name: fd.get("name"),
      description: String(fd.get("description") ?? "") || undefined,
      durationMin: num(fd.get("durationMin")),
      price: num(fd.get("price")),
    });
    const id = String(fd.get("serviceId") ?? "") || undefined;
    await saveService(organization, input, id);
    revalidatePath(`/org/${slug}/settings`);
    return done(id ? "Service updated." : "Service added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function toggleServiceAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  await setServiceActive(organization, String(fd.get("serviceId") ?? ""), fd.get("active") === "true");
  revalidatePath(`/org/${slug}/settings`);
  return done("Done.");
}

export async function saveHoursAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  try {
    const rows: { weekday: number; opensAt: string; closesAt: string }[] = [];
    for (let d = 0; d < 7; d++)
      for (let i = 0; i < 2; i++) {
        const opensAt = String(fd.get(`open_${d}_${i}`) ?? "");
        const closesAt = String(fd.get(`close_${d}_${i}`) ?? "");
        if (opensAt && closesAt) rows.push({ weekday: d, opensAt, closesAt });
        else if (opensAt || closesAt) return problem("Fill both the opening and the closing time, or leave both empty.");
      }
    await setWeeklyHours(organization, rows);
    revalidatePath(`/org/${slug}/settings`);
    return done("Opening hours saved.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function addClosureAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  try {
    const from = String(fd.get("from") ?? "");
    await addClosure(organization, from, String(fd.get("to") ?? "") || from, String(fd.get("reason") ?? ""));
    revalidatePath(`/org/${slug}/settings`);
    return done("Closure added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function removeClosureAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  await removeClosure(organization, String(fd.get("closureId") ?? ""));
  revalidatePath(`/org/${slug}/settings`);
  return done("Removed.");
}

/** Approve, reject, cancel, complete or no-show a booking — staff may do this too. */
export async function decideBookingAction(_p: FormState, fd: FormData): Promise<FormState> {
  const slug = String(fd.get("slug") ?? "");
  const { organization } = await requireOrganizationAccess(slug);
  const decision = z.enum(["approve", "reject", "cancel", "complete", "no_show"]).safeParse(fd.get("decision"));
  if (!decision.success) return problem("Unknown action.");
  const r = await decideBooking(organization, String(fd.get("bookingId") ?? ""), decision.data);
  if (r.ok) await notifyOwnerDecision(r.runId);
  revalidatePath(`/org/${slug}`, "layout");
  return r.ok ? done("Done.") : problem(r.message);
}

export async function saveCatalogItemAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  try {
    const input = catalogInputSchema.parse({
      name: fd.get("name"),
      description: String(fd.get("description") ?? "") || undefined,
      category: String(fd.get("category") ?? "") || undefined,
      price: num(fd.get("price")),
    });
    const id = String(fd.get("itemId") ?? "") || undefined;
    await saveCatalogItem(organization, input, id);
    revalidatePath(`/org/${slug}/settings`);
    return done(id ? "Item updated." : "Item added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function toggleCatalogItemAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { organization, slug } = await manager(fd);
  await setItemAvailable(organization, String(fd.get("itemId") ?? ""), fd.get("available") === "true");
  revalidatePath(`/org/${slug}/settings`);
  return done("Done.");
}

/** Accept, reject, mark preparing/ready/completed or cancel an order — staff may do this too. */
export async function decideOrderAction(_p: FormState, fd: FormData): Promise<FormState> {
  const slug = String(fd.get("slug") ?? "");
  const { organization } = await requireOrganizationAccess(slug);
  const decision = z.enum(["accept", "reject", "preparing", "ready", "complete", "cancel"]).safeParse(fd.get("decision"));
  if (!decision.success) return problem("Unknown action.");
  const r = await decideOrder(organization, String(fd.get("orderId") ?? ""), decision.data);
  if (r.ok) await notifyOwnerDecision(r.runId);
  revalidatePath(`/org/${slug}`, "layout");
  return r.ok ? done("Done.") : problem(r.message);
}
