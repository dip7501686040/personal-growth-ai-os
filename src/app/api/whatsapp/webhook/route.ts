import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { verifySignature } from "@/lib/whatsapp/signature";
import { parseAccountEvents, parseInbound } from "@/lib/whatsapp/payload";
import { applyTemplateStatus } from "@/domain/whatsapp/templates";
import { applyNameUpdate } from "@/domain/whatsapp/numbers";
import { handleInboundMessage } from "@/domain/whatsapp/inbound";

/**
 * Meta's WhatsApp webhook (register `<APP_URL>/api/whatsapp/webhook` in the Meta app, with the same verify token
 * as WHATSAPP_VERIFY_TOKEN and the "messages" field subscribed).
 *
 *  GET   the one-time handshake: Meta sends hub.verify_token and expects hub.challenge back.
 *  POST  every inbound message and status update. Signed with the app secret; anything unsigned is refused
 *        before it reaches the database or a model.
 */

export const dynamic = "force-dynamic";

const text = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const expected = env.WHATSAPP_VERIFY_TOKEN;
  const given = q.get("hub.verify_token");
  if (expected && q.get("hub.mode") === "subscribe" && given && sameSecret(given, expected)) {
    return new NextResponse(q.get("hub.challenge") ?? "", { status: 200, headers: text });
  }
  return new NextResponse("forbidden", { status: 403, headers: text });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!(await verifySignature(raw, req.headers.get("x-hub-signature-256"), env.WHATSAPP_APP_SECRET))) {
    // Usually a wrong or missing WHATSAPP_APP_SECRET on the Worker. Never log the signature or the body.
    console.warn("[whatsapp] webhook refused: bad or missing signature", { appSecretSet: Boolean(env.WHATSAPP_APP_SECRET) });
    return new NextResponse("forbidden", { status: 403, headers: text });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new NextResponse("bad request", { status: 400, headers: text });
  }

  // Answer Meta with 200 whatever happens to one message: a 5xx makes it re-send the whole batch (duplicates
  // are recognised, but a poison message would be retried for days).
  // Meta telling us about our own account: a template approved or rejected, a display name reviewed.
  const events = parseAccountEvents(payload);
  for (const t of events.templates) {
    try {
      const r = await applyTemplateStatus({ event: t.event, name: t.name, language: t.language, reason: t.reason, templateId: t.templateId });
      console.info("[whatsapp] template update", { name: t.name, event: t.event, result: r });
    } catch (e) {
      console.error("[whatsapp] template update failed", e instanceof Error ? e.message : e);
    }
  }
  for (const n of events.names) {
    try {
      const r = await applyNameUpdate(n);
      console.info("[whatsapp] display name review", { decision: n.decision, result: r });
    } catch (e) {
      console.error("[whatsapp] display name update failed", e instanceof Error ? e.message : e);
    }
  }

  const inbound = parseInbound(payload);
  if (inbound.length === 0 && events.templates.length === 0 && events.names.length === 0) console.info("[whatsapp] webhook ok, no inbound messages (status update or other event)");
  for (const msg of inbound) {
    try {
      // Outcome only (no phone numbers, no message text): lets you see why a message got no reply.
      const outcome = await handleInboundMessage(msg);
      console.info("[whatsapp] inbound", { phoneNumberId: msg.phoneNumberId, type: msg.type, outcome: outcome.status, reason: "reason" in outcome ? outcome.reason : undefined });
    } catch (e) {
      console.error("[whatsapp] inbound message failed", e instanceof Error ? e.message : e);
    }
  }
  return new NextResponse("ok", { status: 200, headers: text });
}
