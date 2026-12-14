import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { automations, organizations, type Automation, type Organization } from "@/lib/db/schema";
import { getAgent } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import { listWebsitesForOrganization } from "@/domain/websites/service";

/**
 * WhatsApp automations provided to organizations. A registry: it records what each organization was given
 * and how far along it is. Nothing here sends a WhatsApp message yet.
 * Like the rest of the organization domain, these functions trust the ids their caller already authorised.
 */

export type AutomationStatus = Automation["status"];
export type AutomationRow = Automation & { organization: Pick<Organization, "id" | "slug" | "name">; agent: AgentDefinition | null; websiteLabel: string | null };

export const automationInputSchema = z.object({
  name: z.string().trim().min(2, "Enter a name for the automation.").max(80),
  kind: z.enum(["agent", "task"]),
  agentId: z.string().trim().max(60).default(""),
  websiteId: z.union([z.literal(""), z.uuid()]).default(""),
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^[+\d\s()-]*$/, "Use digits, spaces, + ( ) and - in the phone number.")
    .default(""),
  /** Meta's id for the number (WhatsApp Manager → API setup). Incoming messages are routed by it. */
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^(\d{5,20})?$/, "The phone number ID is the long number on Meta's API setup page (digits only, not the phone number itself).")
    .default(""),
  description: z.string().trim().max(500).default(""),
});
export type AutomationInput = z.infer<typeof automationInputSchema>;

type Result<T = void> = ({ ok: true } & (T extends void ? object : { value: T })) | { ok: false; message: string };

async function withContext(rows: Automation[]): Promise<AutomationRow[]> {
  if (rows.length === 0) return [];
  const orgs = await db
    .select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
    .from(organizations)
    .where(inArray(organizations.id, [...new Set(rows.map((r) => r.organizationId))]));
  const byOrg = new Map(orgs.map((o) => [o.id, o]));
  const sitesByOrg = new Map<string, Awaited<ReturnType<typeof listWebsitesForOrganization>>>();
  for (const id of byOrg.keys()) sitesByOrg.set(id, await listWebsitesForOrganization(id));
  return rows.flatMap((r) => {
    const organization = byOrg.get(r.organizationId);
    if (!organization) return [];
    const site = r.websiteId ? sitesByOrg.get(r.organizationId)?.find((w) => w.id === r.websiteId) : undefined;
    return [{ ...r, organization, agent: r.agentId ? (getAgent(r.agentId) ?? null) : null, websiteLabel: site ? `${site.agent.name} website` : null }];
  });
}

export async function listAutomations(): Promise<AutomationRow[]> {
  const rows = await db.select().from(automations).orderBy(automations.createdAt);
  return (await withContext(rows)).sort((a, b) => a.organization.name.localeCompare(b.organization.name) || a.name.localeCompare(b.name));
}

export async function listAutomationsForOrganization(organizationId: string): Promise<AutomationRow[]> {
  return withContext(await db.select().from(automations).where(eq(automations.organizationId, organizationId)).orderBy(automations.createdAt));
}

export async function getAutomation(id: string): Promise<AutomationRow | null> {
  const [row] = await db.select().from(automations).where(eq(automations.id, id)).limit(1);
  return row ? ((await withContext([row]))[0] ?? null) : null;
}

/** Starts an automation for an organization as a draft; the details are filled in on its own page. */
export async function createAutomation(organizationId: string, input: { name: string; kind: "agent" | "task" }): Promise<Result<Automation>> {
  const parsed = automationInputSchema.pick({ name: true, kind: true }).safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const [created] = await db.insert(automations).values({ organizationId, ...parsed.data }).returning();
  return { ok: true, value: created };
}

/**
 * Saves the details. An agent automation must use an agent the organization has been assigned, and a linked
 * website must be one of the organization's own (and for the same agent).
 */
export async function updateAutomation(id: string, organizationId: string, raw: unknown): Promise<Result> {
  const parsed = automationInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const input = parsed.data;
  const sites = await listWebsitesForOrganization(organizationId);

  let agentId: string | null = null;
  if (input.kind === "agent") {
    if (!input.agentId) return { ok: false, message: "Choose which agent this automation uses." };
    if (!sites.some((w) => w.agentId === input.agentId)) return { ok: false, message: "That agent isn't assigned to this organization yet." };
    agentId = input.agentId;
  }
  let websiteId: string | null = null;
  if (input.websiteId) {
    const site = sites.find((w) => w.id === input.websiteId);
    if (!site) return { ok: false, message: "That website doesn't belong to this organization." };
    if (agentId && site.agentId !== agentId) return { ok: false, message: "The website is for a different agent than the automation." };
    websiteId = site.id;
  }
  try {
    await db
      .update(automations)
      .set({
        name: input.name,
        kind: input.kind,
        agentId,
        websiteId,
        phone: input.phone,
        phoneNumberId: input.phoneNumberId || null,
        description: input.description,
        updatedAt: new Date(),
      })
      .where(and(eq(automations.id, id), eq(automations.organizationId, organizationId)));
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
    if (code === "23505") return { ok: false, message: "That phone number ID is already used by another automation." };
    throw e;
  }
  return { ok: true };
}

/**
 * `live` needs the WhatsApp number (and, for an agent automation, the agent and Meta's phone number id, which is how
 * incoming messages find it); anything else can be set freely. For an agent automation, "being set up" and "live"
 * both answer customers (setup is for testing with Meta's test number); paused and planned do not.
 */
export async function setAutomationStatus(id: string, status: AutomationStatus): Promise<Result> {
  const [row] = await db.select().from(automations).where(eq(automations.id, id)).limit(1);
  if (!row) return { ok: false, message: "Automation not found." };
  if (status === "live") {
    if (!row.phone.trim()) return { ok: false, message: "Add the WhatsApp number before making it live." };
    if (row.kind === "agent" && !row.agentId) return { ok: false, message: "Choose the agent before making it live." };
    if (row.kind === "agent" && !row.phoneNumberId) return { ok: false, message: "Add the phone number ID from Meta before making it live." };
  }
  await db.update(automations).set({ status, updatedAt: new Date() }).where(eq(automations.id, id));
  return { ok: true };
}

export async function removeAutomation(id: string) {
  await db.delete(automations).where(eq(automations.id, id));
}
