"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import {
  createOrganization,
  deleteOrganization,
  renameOrganization,
  inviteMember,
  removeMember,
  revokeInvite,
  setOrganizationAgent,
  setOrganizationStatus,
} from "@/domain/organizations/service";
import { setOrganizationLimits } from "@/domain/usage/limits";

/**
 * Platform-admin actions. Server actions are callable directly, so each one
 * re-checks the caller is the admin — the page guard isn't enough.
 */

export type OrganizationFormState = { ok: boolean; message: string } | null;

const createSchema = z.object({
  name: z.string().trim().min(2, "Enter the organization's name.").max(80),
  slug: z
    .string()
    .trim()
    .max(64)
    .regex(/^[a-z0-9-]*$/, "Use lowercase letters, numbers and dashes only.")
    .optional(),
  ownerEmail: z.union([z.literal(""), z.email("Enter a valid owner email.")]).optional(),
});

export async function createOrganizationAction(_prev: OrganizationFormState, formData: FormData): Promise<OrganizationFormState> {
  await requireAdmin();
  const parsed = createSchema.safeParse({
    name: formData.get("name"),
    slug: (formData.get("slug") as string | null) ?? "",
    ownerEmail: (formData.get("ownerEmail") as string | null) ?? "",
  });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const organization = await createOrganization({
    name: parsed.data.name,
    slug: parsed.data.slug || undefined,
    ownerEmail: parsed.data.ownerEmail || undefined,
  });
  revalidatePath("/business/organizations");
  redirect(`/business/organizations/${organization.slug}`);
}

const ids = z.object({ organizationId: z.uuid() });

/** Resolves the organization from the id and re-checks it exists; admin-only. */
async function adminOrganization(formData: FormData) {
  await requireAdmin();
  const { organizationId } = ids.parse({ organizationId: formData.get("organizationId") });
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (!organization) throw new Error("Organization not found.");
  return organization;
}

export async function setAgentAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  const { agentId, enabled } = z
    .object({ agentId: z.string().min(1), enabled: z.enum(["true", "false"]) })
    .parse({ agentId: formData.get("agentId"), enabled: formData.get("enabled") });
  await setOrganizationAgent(organization.id, agentId, enabled === "true");
  revalidatePath(`/business/organizations/${organization.slug}`);
  revalidatePath(`/org/${organization.slug}`, "layout");
}

export async function inviteAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  const { email, role } = z
    .object({ email: z.email(), role: z.enum(["owner", "staff"]) })
    .parse({ email: formData.get("email"), role: formData.get("role") ?? "owner" });
  await inviteMember(organization.id, email, role);
  revalidatePath(`/business/organizations/${organization.slug}`);
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  await revokeInvite(organization.id, z.uuid().parse(formData.get("inviteId")));
  revalidatePath(`/business/organizations/${organization.slug}`);
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  await removeMember(organization.id, z.uuid().parse(formData.get("memberId")));
  revalidatePath(`/business/organizations/${organization.slug}`);
}

export async function setStatusAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  const status = z.enum(["active", "suspended"]).parse(formData.get("status"));
  await setOrganizationStatus(organization.id, status);
  revalidatePath(`/business/organizations/${organization.slug}`);
}

export async function setLimitsAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  const v = z
    .object({
      aiCallsPerDay: z.coerce.number().int().min(0).max(100_000),
      runsPerDay: z.coerce.number().int().min(0).max(100_000),
    })
    .parse({ aiCallsPerDay: formData.get("aiCallsPerDay"), runsPerDay: formData.get("runsPerDay") });
  await setOrganizationLimits(organization.id, v);
  revalidatePath(`/business/organizations/${organization.slug}`);
  revalidatePath(`/org/${organization.slug}/usage`);
}

export async function renameOrganizationAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  const { name } = z.object({ name: z.string().trim().min(2).max(80) }).parse({ name: formData.get("name") });
  await renameOrganization(organization.id, name);
  revalidatePath("/business/organizations");
  revalidatePath(`/business/organizations/${organization.slug}`);
  revalidatePath(`/org/${organization.slug}`, "layout");
}

/** Deleting is irreversible, so the admin must type the organization's exact name; checked here, not just in the form. */
export async function deleteOrganizationAction(formData: FormData): Promise<void> {
  const organization = await adminOrganization(formData);
  if (String(formData.get("confirm") ?? "").trim() !== organization.name) throw new Error("The name you typed doesn't match.");
  await deleteOrganization(organization.id);
  revalidatePath("/business/organizations");
  redirect("/business/organizations");
}
