"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { shops } from "@/lib/db/schema";
import {
  createShop,
  inviteMember,
  removeMember,
  revokeInvite,
  setShopAgent,
  setShopStatus,
} from "@/domain/shops/service";
import { setShopLimits } from "@/domain/usage/limits";

/**
 * Platform-admin actions. Server actions are callable directly, so each one
 * re-checks the caller is the admin — the page guard isn't enough.
 */

export type ShopFormState = { ok: boolean; message: string } | null;

const createSchema = z.object({
  name: z.string().trim().min(2, "Enter the shop's name.").max(80),
  slug: z
    .string()
    .trim()
    .max(64)
    .regex(/^[a-z0-9-]*$/, "Use lowercase letters, numbers and dashes only.")
    .optional(),
  ownerEmail: z.union([z.literal(""), z.email("Enter a valid owner email.")]).optional(),
});

export async function createShopAction(_prev: ShopFormState, formData: FormData): Promise<ShopFormState> {
  await requireAdmin();
  const parsed = createSchema.safeParse({
    name: formData.get("name"),
    slug: (formData.get("slug") as string | null) ?? "",
    ownerEmail: (formData.get("ownerEmail") as string | null) ?? "",
  });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const shop = await createShop({
    name: parsed.data.name,
    slug: parsed.data.slug || undefined,
    ownerEmail: parsed.data.ownerEmail || undefined,
  });
  revalidatePath("/business/shops");
  redirect(`/business/shops/${shop.slug}`);
}

const ids = z.object({ shopId: z.uuid() });

/** Resolves the shop from the id and re-checks it exists; admin-only. */
async function adminShop(formData: FormData) {
  await requireAdmin();
  const { shopId } = ids.parse({ shopId: formData.get("shopId") });
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) throw new Error("Shop not found.");
  return shop;
}

export async function setAgentAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  const { agentId, enabled } = z
    .object({ agentId: z.string().min(1), enabled: z.enum(["true", "false"]) })
    .parse({ agentId: formData.get("agentId"), enabled: formData.get("enabled") });
  await setShopAgent(shop.id, agentId, enabled === "true");
  revalidatePath(`/business/shops/${shop.slug}`);
  revalidatePath(`/shop/${shop.slug}`, "layout");
}

export async function inviteAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  const { email, role } = z
    .object({ email: z.email(), role: z.enum(["owner", "staff"]) })
    .parse({ email: formData.get("email"), role: formData.get("role") ?? "owner" });
  await inviteMember(shop.id, email, role);
  revalidatePath(`/business/shops/${shop.slug}`);
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  await revokeInvite(shop.id, z.uuid().parse(formData.get("inviteId")));
  revalidatePath(`/business/shops/${shop.slug}`);
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  await removeMember(shop.id, z.uuid().parse(formData.get("memberId")));
  revalidatePath(`/business/shops/${shop.slug}`);
}

export async function setStatusAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  const status = z.enum(["active", "suspended"]).parse(formData.get("status"));
  await setShopStatus(shop.id, status);
  revalidatePath(`/business/shops/${shop.slug}`);
}

export async function setLimitsAction(formData: FormData): Promise<void> {
  const shop = await adminShop(formData);
  const v = z
    .object({
      aiCallsPerDay: z.coerce.number().int().min(0).max(100_000),
      runsPerDay: z.coerce.number().int().min(0).max(100_000),
    })
    .parse({ aiCallsPerDay: formData.get("aiCallsPerDay"), runsPerDay: formData.get("runsPerDay") });
  await setShopLimits(shop.id, v);
  revalidatePath(`/business/shops/${shop.slug}`);
  revalidatePath(`/shop/${shop.slug}/usage`);
}
