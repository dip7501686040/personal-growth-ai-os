import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizationLimits } from "@/lib/db/schema";

/** Allowances for an organization with no `organization_limits` row. One customer turn is about 6 model calls. */
export const DEFAULT_LIMITS = { aiCallsPerDay: 100, runsPerDay: 150 } as const;

export type OrganizationLimitValues = { aiCallsPerDay: number; runsPerDay: number };

export async function getOrganizationLimits(organizationId: string): Promise<OrganizationLimitValues> {
  const [row] = await db.select().from(organizationLimits).where(eq(organizationLimits.organizationId, organizationId)).limit(1);
  return row ? { aiCallsPerDay: row.aiCallsPerDay, runsPerDay: row.runsPerDay } : { ...DEFAULT_LIMITS };
}

export async function setOrganizationLimits(organizationId: string, values: OrganizationLimitValues): Promise<void> {
  await db
    .insert(organizationLimits)
    .values({ organizationId, ...values })
    .onConflictDoUpdate({ target: organizationLimits.organizationId, set: { ...values, updatedAt: new Date() } });
}
