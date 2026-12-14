"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOrganizationAccess } from "@/lib/access";
import { resendUndelivered } from "@/domain/conversations/service";

/** Owner or platform admin: send again the WhatsApp replies that never reached the customer. */
export async function resendAction(formData: FormData): Promise<void> {
  const slug = z.string().min(1).max(100).safeParse(formData.get("slug"));
  const id = z.uuid().safeParse(formData.get("conversationId"));
  if (!slug.success || !id.success) return;
  const { access, organization, membership } = await requireOrganizationAccess(slug.data);
  if (access.role !== "admin" && membership?.role !== "owner") return;
  await resendUndelivered(organization.id, id.data);
  revalidatePath(`/org/${organization.slug}/conversations`, "layout");
}
