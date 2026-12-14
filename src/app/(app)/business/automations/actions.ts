"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { createAutomation, getAutomation, removeAutomation, setAutomationStatus, updateAutomation } from "@/domain/automations/service";
import { addNumber, refreshNumber, registerNumber, requestCode, verifyAndRegister } from "@/domain/whatsapp/numbers";

/** Platform-admin actions for WhatsApp automations; each re-checks the caller is the admin. Owners see theirs read-only. */

export type AutomationFormState = { ok: boolean; message: string } | null;

function refresh(organizationSlug: string, id?: string) {
  revalidatePath("/business/automations");
  revalidatePath(`/org/${organizationSlug}`, "layout");
  if (id) revalidatePath(`/business/automations/${id}`);
}

export async function createAutomationAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  await requireAdmin();
  const organizationId = z.uuid().safeParse(formData.get("organizationId"));
  if (!organizationId.success) return { ok: false, message: "Choose an organization." };
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, organizationId.data)).limit(1);
  if (!organization) return { ok: false, message: "Organization not found." };
  const created = await createAutomation(organization.id, { name: String(formData.get("name") ?? ""), kind: formData.get("kind") === "task" ? "task" : "agent" });
  if (!created.ok) return created;
  refresh(organization.slug);
  redirect(`/business/automations/${created.value.id}`);
}

export async function saveAutomationAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  await requireAdmin();
  const id = z.uuid().safeParse(formData.get("automationId"));
  const status = z.enum(["draft", "setup", "live", "paused"]).safeParse(formData.get("status"));
  if (!id.success || !status.success) return { ok: false, message: "Invalid request." };
  const current = await getAutomation(id.data);
  if (!current) return { ok: false, message: "Automation not found." };

  const saved = await updateAutomation(current.id, current.organizationId, Object.fromEntries([...formData].filter(([, v]) => typeof v === "string")));
  if (!saved.ok) return saved;
  if (status.data !== current.status) {
    const changed = await setAutomationStatus(current.id, status.data);
    if (!changed.ok) return { ok: false, message: `Saved, but the status stayed ${current.status}: ${changed.message}` };
  }
  refresh(current.organization.slug, current.id);
  return { ok: true, message: "Saved." };
}

export async function removeAutomationAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const automation = await getAutomation(z.uuid().parse(formData.get("automationId")));
  if (!automation) throw new Error("Automation not found.");
  await removeAutomation(automation.id);
  refresh(automation.organization.slug);
  redirect("/business/automations");
}

/* ───────────────────────── adding the shop's own number ───────────────────────── */
// Each step is one call to Meta (see domain/whatsapp/numbers.ts); the admin sees Meta's own answer if it refuses.

async function numberStep(formData: FormData, run: (id: string) => Promise<{ ok: boolean; message?: string }>, done: string): Promise<AutomationFormState> {
  await requireAdmin();
  const id = z.uuid().safeParse(formData.get("automationId"));
  if (!id.success) return { ok: false, message: "Invalid request." };
  const current = await getAutomation(id.data);
  if (!current) return { ok: false, message: "Automation not found." };
  const out = await run(current.id);
  refresh(current.organization.slug, current.id);
  return out.ok ? { ok: true, message: done } : { ok: false, message: out.message ?? "Meta refused." };
}

export async function addNumberAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  return numberStep(
    formData,
    (id) => addNumber(id, { countryCode: String(formData.get("countryCode") ?? ""), phone: String(formData.get("phone") ?? ""), displayName: String(formData.get("displayName") ?? "") }),
    "Number added. Meta is reviewing the display name. Next: send the verification code.",
  );
}

export async function requestCodeAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  return numberStep(formData, (id) => requestCode(id, formData.get("method") === "VOICE" ? "VOICE" : "SMS"), "Code requested. Meta is sending it to the shop's number now.");
}

export async function verifyNumberAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  const pin = String(formData.get("pin") ?? "").trim();
  return numberStep(formData, (id) => verifyAndRegister(id, String(formData.get("code") ?? ""), pin || undefined), "Verified and registered. The number is ready: set the status to Testing and send it a message.");
}

export async function registerNumberAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  const pin = String(formData.get("pin") ?? "").trim();
  return numberStep(formData, (id) => registerNumber(id, pin || undefined), "Registered. The number is ready.");
}

export async function refreshNumberAction(_prev: AutomationFormState, formData: FormData): Promise<AutomationFormState> {
  return numberStep(
    formData,
    async (id) => {
      const r = await refreshNumber(id);
      return r.ok ? { ok: true } : r;
    },
    "Status refreshed from Meta.",
  );
}
