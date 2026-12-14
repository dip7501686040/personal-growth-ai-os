import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { automations } from "@/lib/db/schema";
import { graphCall, requireWaba } from "@/lib/whatsapp/graph";

/**
 * Putting a shop's own number on the platform's WhatsApp Business Account, from inside the app instead of
 * Meta's dashboard. Four calls to Meta, one per step, so a failure shows exactly which step and why:
 *
 *   1. add          POST /<waba>/phone_numbers          → Meta's id for the number, name sent for review
 *   2. send a code  POST /<number id>/request_code      → Meta texts or calls the number
 *   3. verify       POST /<number id>/verify_code       → proves the shop controls the number
 *   4. register     POST /<number id>/register          → the number can now send and receive
 *
 * Registering sets the number's two-step-verification PIN. We make a random one, use it once and don't keep it:
 * with the access token Meta lets the platform set a new PIN whenever one is needed.
 */

export type NumberStep = "none" | "added" | "code_sent" | "verified" | "registered";
type Done<T = object> = ({ ok: true } & T) | { ok: false; message: string };

const digits = (s: string) => s.replace(/\D/g, "");

async function load(automationId: string) {
  const [a] = await db.select().from(automations).where(eq(automations.id, automationId)).limit(1);
  return a ?? null;
}
const save = (id: string, patch: Partial<typeof automations.$inferInsert>) => db.update(automations).set({ ...patch, updatedAt: new Date() }).where(eq(automations.id, id));

/** Step 1. `phone` is the number without the country code. */
export async function addNumber(automationId: string, input: { countryCode: string; phone: string; displayName: string }): Promise<Done> {
  const waba = requireWaba();
  if (!waba.ok) return { ok: false, message: waba.error };
  const a = await load(automationId);
  if (!a || a.kind !== "agent") return { ok: false, message: "Only an agent automation has a WhatsApp number." };
  if (a.numberStep !== "none") return { ok: false, message: "A number is already being set up for this automation." };
  const cc = digits(input.countryCode);
  let national = digits(input.phone).replace(/^0+/, "");
  if (national.startsWith(cc) && national.length > 10) national = national.slice(cc.length); // pasted with the country code
  const displayName = input.displayName.trim();
  if (!/^\d{1,3}$/.test(cc)) return { ok: false, message: "Enter the country code, e.g. 91." };
  if (national.length < 5 || national.length > 14) return { ok: false, message: "Enter the shop's phone number (without the country code)." };
  if (displayName.length < 3 || displayName.length > 75) return { ok: false, message: "Enter the name customers should see (3–75 characters), usually the shop's name." };

  const res = await graphCall({ method: "POST", path: `${waba.id}/phone_numbers`, body: { cc, phone_number: `${cc}${national}`, verified_name: displayName } });
  if (!res.ok) return { ok: false, message: `Meta refused to add the number: ${res.error}` };
  const id = res.json.id != null ? String(res.json.id) : "";
  if (!/^\d{5,20}$/.test(id)) return { ok: false, message: "Meta accepted the number but returned no id. Check WhatsApp Manager." };
  try {
    await save(a.id, { phoneNumberId: id, phone: `+${cc} ${national}`, displayName, numberStep: "added", nameStatus: "pending" });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { ok: false, message: "That number is already used by another automation." };
    throw e;
  }
  return { ok: true };
}

/** Step 2. */
export async function requestCode(automationId: string, method: "SMS" | "VOICE"): Promise<Done> {
  const a = await load(automationId);
  if (!a?.phoneNumberId || !["added", "code_sent"].includes(a.numberStep)) return { ok: false, message: "Add the number first." };
  const res = await graphCall({ method: "POST", path: `${a.phoneNumberId}/request_code`, query: { code_method: method, language: "en_US" } });
  if (!res.ok) return { ok: false, message: `Meta could not send the code: ${res.error}` };
  await save(a.id, { numberStep: "code_sent" });
  return { ok: true };
}

/** Steps 3 and 4. `pin` only when the number already had a two-step PIN (Meta then needs that one). */
export async function verifyAndRegister(automationId: string, code: string, existingPin?: string): Promise<Done> {
  const a = await load(automationId);
  if (!a?.phoneNumberId || !["code_sent", "verified"].includes(a.numberStep)) return { ok: false, message: "Request a code first." };
  if (a.numberStep === "code_sent") {
    const clean = digits(code);
    if (clean.length < 4 || clean.length > 8) return { ok: false, message: "Enter the code from the text message or call (digits only)." };
    const v = await graphCall({ method: "POST", path: `${a.phoneNumberId}/verify_code`, query: { code: clean } });
    if (!v.ok) return { ok: false, message: `Meta did not accept the code: ${v.error}` };
    await save(a.id, { numberStep: "verified" });
  }
  return registerNumber(a.id, existingPin);
}

/** Step 4 on its own: retry it if verifying worked but registering failed. */
export async function registerNumber(automationId: string, existingPin?: string): Promise<Done> {
  const a = await load(automationId);
  if (!a?.phoneNumberId || a.numberStep !== "verified") return { ok: false, message: "Verify the number first." };
  const pin = existingPin && /^\d{6}$/.test(existingPin) ? existingPin : String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const r = await graphCall({ method: "POST", path: `${a.phoneNumberId}/register`, body: { messaging_product: "whatsapp", pin } });
  if (!r.ok) return { ok: false, message: `The code was accepted but registering failed: ${r.error}. Use “Register again” once fixed.` };
  // A registered number is ready to test: draft → testing (still not live).
  await save(a.id, { numberStep: "registered", ...(a.status === "draft" ? { status: "setup" as const } : {}) });
  return { ok: true };
}

export type NumberStatus = { verifiedName: string | null; nameStatus: string | null; displayPhone: string | null; connection: string | null; quality: string | null };

/** Asks Meta where the number stands (name review, connection, quality) and keeps the name status. */
export async function refreshNumber(automationId: string): Promise<Done<{ status: NumberStatus }>> {
  const a = await load(automationId);
  if (!a?.phoneNumberId) return { ok: false, message: "This automation has no phone number ID yet." };
  const res = await graphCall({ method: "GET", path: a.phoneNumberId, query: { fields: "verified_name,name_status,display_phone_number,status,quality_rating,code_verification_status" } });
  if (!res.ok) return { ok: false, message: `Meta did not answer: ${res.error}` };
  const s = (k: string) => (typeof res.json[k] === "string" ? (res.json[k] as string) : null);
  const status: NumberStatus = { verifiedName: s("verified_name"), nameStatus: s("name_status"), displayPhone: s("display_phone_number"), connection: s("status"), quality: s("quality_rating") };
  await save(a.id, { nameStatus: status.nameStatus ? status.nameStatus.toLowerCase() : a.nameStatus });
  return { ok: true, status };
}

/** Meta's `phone_number_name_update` webhook: the shop's display name was approved, deferred or rejected. */
export async function applyNameUpdate(u: { displayPhone: string; decision: string; name: string | null; reason: string | null }): Promise<"updated" | "ignored"> {
  if (!u.displayPhone) return "ignored";
  const label = u.decision.toLowerCase() + (u.reason && u.reason !== "UNKNOWN" ? ` (${u.reason})` : "");
  const rows = await db
    .update(automations)
    .set({ nameStatus: label, updatedAt: new Date() })
    .where(sql`regexp_replace(${automations.phone}, '\\D', '', 'g') = ${u.displayPhone}`)
    .returning({ id: automations.id });
  return rows.length ? "updated" : "ignored";
}
