"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { websiteConfigFormSchema } from "@/domain/websites/config";
import { assignAgent, getWebsite, removeWebsite, setWebsiteStatus, updateWebsiteConfig } from "@/domain/websites/service";

/**
 * Platform-admin actions for websites. Server actions are callable directly, so each one re-checks the caller
 * is the admin. Websites are customised by the admin only; owners see theirs read-only.
 */

export type WebsiteFormState = { ok: boolean; message: string } | null;

function refresh(organizationSlug: string, websiteId?: string) {
  revalidatePath("/business/websites");
  revalidatePath("/business/agents");
  revalidatePath(`/business/organizations/${organizationSlug}`);
  revalidatePath(`/org/${organizationSlug}`, "layout");
  if (websiteId) revalidatePath(`/business/websites/${websiteId}`);
}

/** Assigns an agent to an organization: creates its website as a draft, then opens it for customising. */
export async function assignAgentAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const { organizationId, agentId } = z.object({ organizationId: z.uuid(), agentId: z.string().min(1) }).parse({
    organizationId: formData.get("organizationId"),
    agentId: formData.get("agentId"),
  });
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (!organization) throw new Error("Organization not found.");
  const site = await assignAgent(organization.id, agentId);
  refresh(organization.slug, site.id);
  redirect(`/business/websites/${site.id}`);
}

async function adminWebsite(formData: FormData) {
  await requireAdmin();
  const id = z.uuid().parse(formData.get("websiteId"));
  const site = await getWebsite(id);
  if (!site) throw new Error("Website not found.");
  return site;
}

export async function updateWebsiteAction(_prev: WebsiteFormState, formData: FormData): Promise<WebsiteFormState> {
  const site = await adminWebsite(formData);
  const parsed = websiteConfigFormSchema.safeParse(Object.fromEntries([...formData].filter(([, v]) => typeof v === "string")));
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  await updateWebsiteConfig(site.id, parsed.data);
  refresh(site.organization.slug, site.id);
  return { ok: true, message: "Saved." };
}

export async function setWebsiteStatusAction(formData: FormData): Promise<void> {
  const site = await adminWebsite(formData);
  const status = z.enum(["draft", "live", "paused"]).parse(formData.get("status"));
  await setWebsiteStatus(site.id, status);
  refresh(site.organization.slug, site.id);
}

export async function removeWebsiteAction(formData: FormData): Promise<void> {
  const site = await adminWebsite(formData);
  await removeWebsite(site.id);
  refresh(site.organization.slug);
  redirect("/business/websites");
}
