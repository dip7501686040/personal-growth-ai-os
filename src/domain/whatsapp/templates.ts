import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { whatsappTemplates } from "@/lib/db/schema";
import { graphCall, requireWaba } from "@/lib/whatsapp/graph";

/**
 * WhatsApp lets a business send free-form text only within 24 hours of the customer's last message. After that
 * the only thing it may send is a message template that Meta has approved. These are the platform's templates:
 * the owner's decisions on bookings and orders, which can easily arrive a day later. They are fixed texts with
 * numbered variables ({{1}} = the business's name…), submitted to Meta from Business → WhatsApp → Templates.
 *
 * Meta's rules we keep: a variable is never the first or last thing in the text, every variable has an example,
 * and values never contain line breaks.
 */

export const TEMPLATE_LANGUAGE = "en";

export const TEMPLATE_DEFS = {
  booking_confirmed: {
    label: "Booking confirmed",
    body: "Good news — {{1}} confirmed your booking on {{2}}. Your reference is {{3}}. See you soon!",
    example: ["Glow Salon", "Mon 9 Jun at 10:00", "A1B2C3"],
  },
  booking_declined: {
    label: "Booking declined",
    body: "Sorry — {{1}} couldn't accept your booking on {{2}} (reference {{3}}). Please message us to find another time.",
    example: ["Glow Salon", "Mon 9 Jun at 10:00", "A1B2C3"],
  },
  booking_unanswered: {
    label: "Booking not answered in time",
    body: "Sorry — {{1}} didn't get back to you about your booking on {{2}} (reference {{3}}), so it hasn't been confirmed. Please message us to find another time.",
    example: ["Glow Salon", "Mon 9 Jun at 10:00", "A1B2C3"],
  },
  order_accepted: {
    label: "Order accepted",
    body: "Good news — {{1}} accepted your order {{2}}. We'll let you know when it's ready.",
    example: ["Spice Corner", "D4E5F6"],
  },
  order_rejected: {
    label: "Order declined",
    body: "Sorry — {{1}} couldn't take your order {{2}}. Please message us if you'd like to try something else.",
    example: ["Spice Corner", "D4E5F6"],
  },
  order_ready: {
    label: "Order ready",
    body: "Good news — your order {{2}} from {{1}} is ready. Please message us if you have any questions.",
    example: ["Spice Corner", "D4E5F6"],
  },
  order_cancelled: {
    label: "Order cancelled",
    body: "Update from {{1}}: your order {{2}} was cancelled. Please message us if you have questions.",
    example: ["Spice Corner", "D4E5F6"],
  },
  order_unanswered: {
    label: "Order not answered in time",
    body: "Sorry — {{1}} didn't get back to you about order {{2}}, so it hasn't been accepted. Please message us if you'd still like it.",
    example: ["Spice Corner", "D4E5F6"],
  },
} as const;

export type TemplateKey = keyof typeof TEMPLATE_DEFS;
export const isTemplateKey = (k: string): k is TemplateKey => Object.prototype.hasOwnProperty.call(TEMPLATE_DEFS, k);

/** What goes on a message so it can be sent as a template once the 24-hour window has closed. */
export type MessageTemplate = { key: TemplateKey; params: string[] };

/** A variable value Meta will accept: one line, single spaces, not empty, not huge. */
export function cleanParam(v: string): string {
  const s = v.replace(/\s+/g, " ").trim().slice(0, 120);
  return s || "-";
}
export const messageTemplate = (key: TemplateKey, params: string[]): MessageTemplate => ({ key, params: params.map(cleanParam) });

/** The readable text of a template with its variables filled in. */
export function renderTemplate(key: TemplateKey, params: string[]): string {
  return TEMPLATE_DEFS[key].body.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => params[Number(n) - 1] ?? "");
}

export type TemplateStatus = "draft" | "pending" | "approved" | "rejected" | "paused" | "disabled";

/** Meta's event / status words → ours. `null` = no change (e.g. FLAGGED is a warning on a template that still works). */
export function statusFromMeta(event: string): TemplateStatus | null {
  switch (event.toUpperCase()) {
    case "APPROVED":
    case "REINSTATED":
    case "UNARCHIVED":
      return "approved";
    case "REJECTED":
      return "rejected";
    case "PENDING":
    case "IN_APPEAL":
      return "pending";
    case "PAUSED":
    case "LOCKED":
    case "LIMIT_EXCEEDED":
      return "paused";
    case "DISABLED":
    case "DELETED":
    case "ARCHIVED":
    case "PENDING_DELETION":
      return "disabled";
    default:
      return null;
  }
}

export type TemplateView = {
  key: TemplateKey;
  label: string;
  body: string;
  example: readonly string[];
  status: TemplateStatus;
  reason: string | null;
  metaTemplateId: string | null;
};

export async function listTemplates(): Promise<TemplateView[]> {
  const rows = await db.select().from(whatsappTemplates);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return (Object.keys(TEMPLATE_DEFS) as TemplateKey[]).map((key) => {
    const row = byKey.get(key);
    const def = TEMPLATE_DEFS[key];
    return { key, label: def.label, body: def.body, example: def.example, status: (row?.status ?? "draft") as TemplateStatus, reason: row?.reason ?? null, metaTemplateId: row?.metaTemplateId ?? null };
  });
}

/** The template Meta has approved for this key, ready to send; null when it can't be used yet. */
export async function approvedTemplate(key: TemplateKey): Promise<{ name: string; language: string } | null> {
  const [row] = await db.select().from(whatsappTemplates).where(eq(whatsappTemplates.key, key)).limit(1);
  return row && row.status === "approved" ? { name: row.key, language: row.language } : null;
}

async function saveRow(key: TemplateKey, patch: Partial<{ status: TemplateStatus; metaTemplateId: string | null; reason: string | null; category: string }>) {
  const def = TEMPLATE_DEFS[key];
  await db
    .insert(whatsappTemplates)
    .values({ key, language: TEMPLATE_LANGUAGE, body: def.body, ...patch })
    .onConflictDoUpdate({ target: whatsappTemplates.key, set: { ...patch, body: def.body, updatedAt: new Date() } });
}

type Done = { ok: true; status: TemplateStatus } | { ok: false; message: string };

/** Sends a template's text to Meta for approval. Utility templates are often approved within minutes. */
export async function submitTemplate(key: TemplateKey): Promise<Done> {
  const waba = requireWaba();
  if (!waba.ok) return { ok: false, message: waba.error };
  const def = TEMPLATE_DEFS[key];
  const res = await graphCall({
    method: "POST",
    path: `${waba.id}/message_templates`,
    body: {
      name: key,
      language: TEMPLATE_LANGUAGE,
      category: "UTILITY",
      components: [{ type: "BODY", text: def.body, example: { body_text: [[...def.example]] } }],
    },
  });
  if (!res.ok) {
    // Submitted before (or by hand in WhatsApp Manager): pick up its current state instead.
    if (/already exist/i.test(res.error)) return refreshTemplate(key);
    return { ok: false, message: res.error };
  }
  const status = statusFromMeta(String(res.json.status ?? "PENDING")) ?? "pending";
  await saveRow(key, { status, metaTemplateId: res.json.id != null ? String(res.json.id) : null, reason: null });
  return { ok: true, status };
}

/** Asks Meta where a template stands (use when a status webhook was missed). */
export async function refreshTemplate(key: TemplateKey): Promise<Done> {
  const waba = requireWaba();
  if (!waba.ok) return { ok: false, message: waba.error };
  const res = await graphCall({ method: "GET", path: `${waba.id}/message_templates`, query: { name: key, fields: "id,name,status,language,category,rejected_reason" } });
  if (!res.ok) return { ok: false, message: res.error };
  const list = Array.isArray(res.json.data) ? (res.json.data as Record<string, unknown>[]) : [];
  const found = list.find((t) => t.name === key && String(t.language ?? "").startsWith(TEMPLATE_LANGUAGE));
  if (!found) return { ok: false, message: "Meta has no template with this name yet. Submit it first." };
  const status = statusFromMeta(String(found.status ?? "")) ?? "pending";
  const reason = typeof found.rejected_reason === "string" && found.rejected_reason !== "NONE" ? found.rejected_reason : null;
  await saveRow(key, { status, metaTemplateId: found.id != null ? String(found.id) : null, reason });
  return { ok: true, status };
}

export type TemplateStatusUpdate = { event: string; name: string; language: string; reason: string | null; templateId: string | null };

/** A `message_template_status_update` webhook: Meta approved, rejected or paused one of our templates. */
export async function applyTemplateStatus(u: TemplateStatusUpdate): Promise<"updated" | "ignored"> {
  if (!isTemplateKey(u.name) || !u.language.startsWith(TEMPLATE_LANGUAGE)) return "ignored";
  const status = statusFromMeta(u.event);
  if (!status) return "ignored";
  await saveRow(u.name, { status, reason: u.reason && u.reason !== "NONE" ? u.reason : null, ...(u.templateId ? { metaTemplateId: u.templateId } : {}) });
  return "updated";
}
