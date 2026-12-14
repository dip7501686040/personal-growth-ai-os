"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/access";
import { isTemplateKey, refreshTemplate, submitTemplate } from "@/domain/whatsapp/templates";

/** Platform-admin actions on the WhatsApp message templates. */
export type TemplateActionState = { ok: boolean; message: string } | null;

export async function templateAction(_prev: TemplateActionState, formData: FormData): Promise<TemplateActionState> {
  await requireAdmin();
  const key = String(formData.get("key") ?? "");
  if (!isTemplateKey(key)) return { ok: false, message: "Unknown template." };
  const out = formData.get("intent") === "refresh" ? await refreshTemplate(key) : await submitTemplate(key);
  revalidatePath("/business/automations/templates");
  return out.ok ? { ok: true, message: `Meta says: ${out.status}.` } : { ok: false, message: out.message };
}
