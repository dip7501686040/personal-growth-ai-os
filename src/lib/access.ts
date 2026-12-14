import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import type { User } from "@supabase/supabase-js";
import { db } from "@/lib/db";
import { organizationMembers, organizations, type Organization } from "@/lib/db/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminEmail, isDemoEmail } from "@/lib/env";
import { resolveRole, type Role } from "@/lib/roles";
import { claimOrganizationInvites } from "@/lib/organization-invites";

/**
 * Who is signed in, and what they may see.
 *  - admin: the platform admin (ALLOWED_EMAILS) — the whole personal app plus every organization.
 *  - demo:  the public demo account — the personal app with sample data, never organizations.
 *  - organization:  an organization owner/staff member — only their own organization(s).
 *  - none:  signed in, but not allowed anywhere.
 */
export type { Role };

export type OrganizationMembership = {
  organizationId: string;
  slug: string;
  name: string;
  role: "owner" | "staff";
};

export type Access = { user: User; role: Role; organizations: OrganizationMembership[] };

async function currentUser(): Promise<User | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}

async function listMemberships(userId: string): Promise<OrganizationMembership[]> {
  const rows = await db
    .select({
      organizationId: organizations.id,
      slug: organizations.slug,
      name: organizations.name,
      role: organizationMembers.role,
    })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
    .where(and(eq(organizationMembers.userId, userId), eq(organizations.status, "active")))
    .orderBy(organizations.name);
  return rows;
}

/** Null when nobody is signed in. Cached per request. */
export const getAccess = cache(async (): Promise<Access | null> => {
  const user = await currentUser();
  if (!user) return null;
  // Admins and the demo account never need a membership lookup.
  const email = user.email ?? null;
  if (isAdminEmail(email)) return { user, role: "admin", organizations: [] };
  if (isDemoEmail(email)) return { user, role: "demo", organizations: [] };
  let memberships = await listMemberships(user.id);
  if (memberships.length === 0 && user.email_confirmed_at) {
    // First sign-in of an invited owner (or a retry if the callback couldn't claim it).
    if ((await claimOrganizationInvites(user.id, email)) > 0) memberships = await listMemberships(user.id);
  }
  return {
    user,
    role: resolveRole({ isAdmin: false, isDemo: false, hasOrganizations: memberships.length > 0 }),
    organizations: memberships,
  };
});

export async function requireAccess(): Promise<Access> {
  const a = await getAccess();
  if (!a) redirect("/login");
  return a;
}

/** Where a signed-in user should land. */
export function homeFor(a: Access): string {
  if (a.role === "organization") return `/org/${a.organizations[0].slug}`;
  if (a.role === "none") return "/no-access";
  return "/dashboard";
}

/** The personal app (dashboard, skills, career…). Organization owners are sent to their organization. */
export async function requirePersonalAppAccess(): Promise<Access> {
  const a = await requireAccess();
  if (a.role === "admin" || a.role === "demo") return a;
  redirect(homeFor(a));
}

/** Platform-admin-only pages (managing organizations). 404s for anyone else so the page isn't revealed. */
export async function requireAdmin(): Promise<Access> {
  const a = await requireAccess();
  if (a.role !== "admin") notFound();
  return a;
}

export type OrganizationAccess = { access: Access; organization: Organization; membership: OrganizationMembership | null };

/**
 * Access to one organization by slug: the admin may open any organization, a member only their
 * own. Anything else is a 404 — never a hint that the organization exists.
 */
export async function requireOrganizationAccess(slug: string): Promise<OrganizationAccess> {
  const access = await requireAccess();
  if (access.role !== "admin" && access.role !== "organization") notFound();
  const [organization] = await db.select().from(organizations).where(eq(organizations.slug, slug)).limit(1);
  if (!organization) notFound();
  if (access.role === "admin") return { access, organization, membership: null };
  const membership = access.organizations.find((m) => m.organizationId === organization.id);
  if (!membership) notFound();
  return { access, organization, membership };
}
