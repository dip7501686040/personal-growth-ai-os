import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import type { User } from "@supabase/supabase-js";
import { db } from "@/lib/db";
import { shopMembers, shops, type Shop } from "@/lib/db/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminEmail, isDemoEmail } from "@/lib/env";
import { resolveRole, type Role } from "@/lib/roles";
import { claimShopInvites } from "@/lib/shop-invites";

/**
 * Who is signed in, and what they may see.
 *  - admin: the platform admin (ALLOWED_EMAILS) — the whole personal app plus every shop.
 *  - demo:  the public demo account — the personal app with sample data, never shops.
 *  - shop:  a shop owner/staff member — only their own shop(s).
 *  - none:  signed in, but not allowed anywhere.
 */
export type { Role };

export type ShopMembership = {
  shopId: string;
  slug: string;
  name: string;
  role: "owner" | "staff";
};

export type Access = { user: User; role: Role; shops: ShopMembership[] };

async function currentUser(): Promise<User | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}

async function listMemberships(userId: string): Promise<ShopMembership[]> {
  const rows = await db
    .select({
      shopId: shops.id,
      slug: shops.slug,
      name: shops.name,
      role: shopMembers.role,
    })
    .from(shopMembers)
    .innerJoin(shops, eq(shops.id, shopMembers.shopId))
    .where(and(eq(shopMembers.userId, userId), eq(shops.status, "active")))
    .orderBy(shops.name);
  return rows;
}

/** Null when nobody is signed in. Cached per request. */
export const getAccess = cache(async (): Promise<Access | null> => {
  const user = await currentUser();
  if (!user) return null;
  // Admins and the demo account never need a membership lookup.
  const email = user.email ?? null;
  if (isAdminEmail(email)) return { user, role: "admin", shops: [] };
  if (isDemoEmail(email)) return { user, role: "demo", shops: [] };
  let memberships = await listMemberships(user.id);
  if (memberships.length === 0 && user.email_confirmed_at) {
    // First sign-in of an invited owner (or a retry if the callback couldn't claim it).
    if ((await claimShopInvites(user.id, email)) > 0) memberships = await listMemberships(user.id);
  }
  return {
    user,
    role: resolveRole({ isAdmin: false, isDemo: false, hasShops: memberships.length > 0 }),
    shops: memberships,
  };
});

export async function requireAccess(): Promise<Access> {
  const a = await getAccess();
  if (!a) redirect("/login");
  return a;
}

/** Where a signed-in user should land. */
export function homeFor(a: Access): string {
  if (a.role === "shop") return `/shop/${a.shops[0].slug}`;
  if (a.role === "none") return "/no-access";
  return "/dashboard";
}

/** The personal app (dashboard, skills, career…). Shop owners are sent to their shop. */
export async function requirePersonalAppAccess(): Promise<Access> {
  const a = await requireAccess();
  if (a.role === "admin" || a.role === "demo") return a;
  redirect(homeFor(a));
}

/** Platform-admin-only pages (managing shops). 404s for anyone else so the page isn't revealed. */
export async function requireAdmin(): Promise<Access> {
  const a = await requireAccess();
  if (a.role !== "admin") notFound();
  return a;
}

export type ShopAccess = { access: Access; shop: Shop; membership: ShopMembership | null };

/**
 * Access to one shop by slug: the admin may open any shop, a member only their
 * own. Anything else is a 404 — never a hint that the shop exists.
 */
export async function requireShopAccess(slug: string): Promise<ShopAccess> {
  const access = await requireAccess();
  if (access.role !== "admin" && access.role !== "shop") notFound();
  const [shop] = await db.select().from(shops).where(eq(shops.slug, slug)).limit(1);
  if (!shop) notFound();
  if (access.role === "admin") return { access, shop, membership: null };
  const membership = access.shops.find((m) => m.shopId === shop.id);
  if (!membership) notFound();
  return { access, shop, membership };
}
