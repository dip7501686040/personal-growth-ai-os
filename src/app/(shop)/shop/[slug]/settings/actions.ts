"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireShopAccess } from "@/lib/access";
import {
  addClosure,
  decideBooking,
  removeClosure,
  saveService,
  serviceInputSchema,
  setServiceActive,
  setWeeklyHours,
  updateShopSettings,
} from "@/domain/booking/manage";
import { catalogInputSchema, decideOrder, saveCatalogItem, setItemAvailable } from "@/domain/orders/manage";
import { notifyOwnerDecision } from "@/execution-plane/graph/dispatch";
import { isValidTimeZone } from "@/domain/booking/time";

/**
 * Owner actions. Server actions can be called directly, so each one resolves the
 * shop from the slug through requireShopAccess() (admin or a member of that shop)
 * and never trusts an id for another shop: every domain function filters by shop.id.
 */

export type FormState = { ok: boolean; message: string } | null;
const done = (message: string): FormState => ({ ok: true, message });
const problem = (message: string): FormState => ({ ok: false, message });

async function manager(formData: FormData) {
  const slug = String(formData.get("slug") ?? "");
  const { access, shop, membership } = await requireShopAccess(slug);
  // Staff can handle bookings; the shop's setup is for owners (and the platform admin).
  if (access.role !== "admin" && membership?.role !== "owner") notFound();
  return { shop, slug };
}

const messageOf = (e: unknown) => (e instanceof z.ZodError ? (e.issues[0]?.message ?? "Check the form.") : e instanceof Error ? e.message : "Something went wrong.");
const num = (v: FormDataEntryValue | null) => (v === null || String(v).trim() === "" ? undefined : Number(v));

export async function saveSettingsAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  try {
    const name = String(fd.get("name") ?? "").trim();
    const timezone = String(fd.get("timezone") ?? "").trim();
    if (name.length < 2) return problem("Enter the shop's name.");
    if (!isValidTimeZone(timezone)) return problem("Unknown time zone. Use a name like Asia/Kolkata.");
    await updateShopSettings(shop, {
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
    revalidatePath(`/shop/${slug}`, "layout");
    return done("Saved.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function saveServiceAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  try {
    const input = serviceInputSchema.parse({
      name: fd.get("name"),
      description: String(fd.get("description") ?? "") || undefined,
      durationMin: num(fd.get("durationMin")),
      price: num(fd.get("price")),
    });
    const id = String(fd.get("serviceId") ?? "") || undefined;
    await saveService(shop, input, id);
    revalidatePath(`/shop/${slug}/settings`);
    return done(id ? "Service updated." : "Service added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function toggleServiceAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  await setServiceActive(shop, String(fd.get("serviceId") ?? ""), fd.get("active") === "true");
  revalidatePath(`/shop/${slug}/settings`);
  return done("Done.");
}

export async function saveHoursAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  try {
    const rows: { weekday: number; opensAt: string; closesAt: string }[] = [];
    for (let d = 0; d < 7; d++)
      for (let i = 0; i < 2; i++) {
        const opensAt = String(fd.get(`open_${d}_${i}`) ?? "");
        const closesAt = String(fd.get(`close_${d}_${i}`) ?? "");
        if (opensAt && closesAt) rows.push({ weekday: d, opensAt, closesAt });
        else if (opensAt || closesAt) return problem("Fill both the opening and the closing time, or leave both empty.");
      }
    await setWeeklyHours(shop, rows);
    revalidatePath(`/shop/${slug}/settings`);
    return done("Opening hours saved.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function addClosureAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  try {
    const from = String(fd.get("from") ?? "");
    await addClosure(shop, from, String(fd.get("to") ?? "") || from, String(fd.get("reason") ?? ""));
    revalidatePath(`/shop/${slug}/settings`);
    return done("Closure added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function removeClosureAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  await removeClosure(shop, String(fd.get("closureId") ?? ""));
  revalidatePath(`/shop/${slug}/settings`);
  return done("Removed.");
}

/** Approve, reject, cancel, complete or no-show a booking — staff may do this too. */
export async function decideBookingAction(_p: FormState, fd: FormData): Promise<FormState> {
  const slug = String(fd.get("slug") ?? "");
  const { shop } = await requireShopAccess(slug);
  const decision = z.enum(["approve", "reject", "cancel", "complete", "no_show"]).safeParse(fd.get("decision"));
  if (!decision.success) return problem("Unknown action.");
  const r = await decideBooking(shop, String(fd.get("bookingId") ?? ""), decision.data);
  if (r.ok) await notifyOwnerDecision(r.runId);
  revalidatePath(`/shop/${slug}`, "layout");
  return r.ok ? done("Done.") : problem(r.message);
}

export async function saveCatalogItemAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  try {
    const input = catalogInputSchema.parse({
      name: fd.get("name"),
      description: String(fd.get("description") ?? "") || undefined,
      category: String(fd.get("category") ?? "") || undefined,
      price: num(fd.get("price")),
    });
    const id = String(fd.get("itemId") ?? "") || undefined;
    await saveCatalogItem(shop, input, id);
    revalidatePath(`/shop/${slug}/settings`);
    return done(id ? "Item updated." : "Item added.");
  } catch (e) {
    return problem(messageOf(e));
  }
}

export async function toggleCatalogItemAction(_p: FormState, fd: FormData): Promise<FormState> {
  const { shop, slug } = await manager(fd);
  await setItemAvailable(shop, String(fd.get("itemId") ?? ""), fd.get("available") === "true");
  revalidatePath(`/shop/${slug}/settings`);
  return done("Done.");
}

/** Accept, reject, mark preparing/ready/completed or cancel an order — staff may do this too. */
export async function decideOrderAction(_p: FormState, fd: FormData): Promise<FormState> {
  const slug = String(fd.get("slug") ?? "");
  const { shop } = await requireShopAccess(slug);
  const decision = z.enum(["accept", "reject", "preparing", "ready", "complete", "cancel"]).safeParse(fd.get("decision"));
  if (!decision.success) return problem("Unknown action.");
  const r = await decideOrder(shop, String(fd.get("orderId") ?? ""), decision.data);
  if (r.ok) await notifyOwnerDecision(r.runId);
  revalidatePath(`/shop/${slug}`, "layout");
  return r.ok ? done("Done.") : problem(r.message);
}
