import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { env } from "@/lib/env";
import { getPublicOrganization, pickAgent } from "@/domain/organizations/public";
import { clientIp } from "@/lib/ratelimit/guard";
import { visitorHash } from "@/domain/usage/guards";
import { submitCustomerMessage, listConversation, type ChatAgentId } from "@/execution-plane/graph/chat";

/**
 * The public chat endpoint for an organization's customers. No login: a customer is an
 * anonymous browser, identified by a random httpOnly cookie whose hash keys the
 * conversation. The organization comes from the URL and is looked up server-side.
 */

export const dynamic = "force-dynamic";

const body = z.object({ message: z.string().max(2000), agent: z.string().max(40).optional() });
const cookieName = (slug: string) => `sc_${slug}`;

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false; // browsers always send Origin on a cross-site or JSON POST
  const allowed = new Set([new URL(req.url).origin, new URL(env.APP_URL).origin]);
  return allowed.has(origin);
}

const noStore = { "cache-control": "no-store" };
const TOKEN_RE = /^[A-Za-z0-9-]{32,80}$/;

/**
 * Who is chatting: the httpOnly cookie, or — when the chat is embedded in another site, where browsers
 * drop third-party cookies — a token the widget keeps in its own localStorage and sends as a header.
 */
async function tokenOf(req: NextRequest, slug: string): Promise<string | undefined> {
  const fromHeader = req.headers.get("x-chat-token");
  if (fromHeader && TOKEN_RE.test(fromHeader)) return fromHeader;
  const fromCookie = (await cookies()).get(cookieName(slug))?.value;
  return fromCookie && TOKEN_RE.test(fromCookie) ? fromCookie : undefined;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const found = await getPublicOrganization(slug);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const def = pickAgent(found, req.nextUrl.searchParams.get("agent"));
  if (!def) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const token = await tokenOf(req, slug);
  if (!token) return NextResponse.json({ messages: [] }, { headers: noStore });
  const after = req.nextUrl.searchParams.get("after") ?? undefined;
  const rows = await listConversation(found.organization, token, after && /^[0-9a-f-]{36}$/.test(after) ? after : undefined, def.id as ChatAgentId);
  return NextResponse.json(
    { messages: rows.filter((m) => m.role !== "system").map((m) => ({ id: m.id, role: m.role, content: m.content })) },
    { headers: noStore },
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const { slug } = await ctx.params;
  const found = await getPublicOrganization(slug);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad_request", message: "Type a message first." }, { status: 400, headers: noStore });

  const def = pickAgent(found, parsed.data.agent);
  if (!def) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

  let token = await tokenOf(req, slug);
  const fresh = !token;
  if (!token) token = `${crypto.randomUUID()}${crypto.randomUUID()}`;

  const result = await submitCustomerMessage(found.organization, token, parsed.data.message, { agentId: def.id as ChatAgentId, visitor: visitorHash(clientIp(req)) });
  if (!result.ok) {
    const status = result.code === "rate_limited" ? 429 : result.code === "unavailable" ? 503 : 400;
    return NextResponse.json({ error: result.code, message: result.message }, { status, headers: noStore });
  }

  // A durable executor took the turn: the page polls for the reply.
  const body2 = {
    ...("processing" in result ? { status: "processing", runId: result.runId } : { id: result.messageId, reply: result.reply, status: result.status }),
    // Handed to the widget once, for embedded use (see tokenOf).
    ...(fresh ? { token } : {}),
  };
  const res = NextResponse.json(body2, { status: "processing" in result ? 202 : 200, headers: noStore });
  if (fresh) {
    res.cookies.set(cookieName(slug), token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  return res;
}
