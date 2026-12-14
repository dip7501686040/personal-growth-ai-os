import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizationInvites, organizationMembers } from "@/lib/db/schema";
import { isAllowedEmail } from "@/lib/env";

const norm = (email: string) => email.trim().toLowerCase();

export async function hasPendingInvite(email: string): Promise<boolean> {
  const [row] = await db
    .select({ id: organizationInvites.id })
    .from(organizationInvites)
    .where(eq(organizationInvites.email, norm(email)))
    .limit(1);
  return !!row;
}

async function isOrganizationMemberEmail(email: string): Promise<boolean> {
  const rows = (await db.execute(
    sql`select 1 from organization_members m join auth.users u on u.id = m.user_id where lower(u.email) = ${norm(email)} limit 1`,
  )) as unknown as unknown[];
  return rows.length > 0;
}

/** May this email request a sign-in link or password reset? */
export async function canSignIn(email: string): Promise<boolean> {
  if (isAllowedEmail(email)) return true;
  return (await hasPendingInvite(email)) || (await isOrganizationMemberEmail(email));
}

/**
 * Turns pending invites for this email into memberships. Called right after a
 * successful sign-in (magic link callback / token confirm). Idempotent.
 */
export async function claimOrganizationInvites(userId: string, email: string | undefined | null): Promise<number> {
  if (!email) return 0;
  const invites = await db.select().from(organizationInvites).where(eq(organizationInvites.email, norm(email)));
  for (const inv of invites) {
    await db
      .insert(organizationMembers)
      .values({ organizationId: inv.organizationId, userId, role: inv.role })
      .onConflictDoNothing();
    await db.delete(organizationInvites).where(and(eq(organizationInvites.id, inv.id)));
  }
  return invites.length;
}
