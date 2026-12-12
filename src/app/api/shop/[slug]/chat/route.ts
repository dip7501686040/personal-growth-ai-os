import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { env } from "@/lib/env";
import { getPublicShop, pickAgent } from "@/domain/shops/public";
import { handleCustomerMessage, listConversation, type ChatAgentId } from "@/execution-plane/graph/chat";

/**
 * The public chat endpoint for a shop's customers. No login: a customer is an
 * anonymous browser, identified by a random httpOnly cookie whose hash keys the
 * conversation. The shop comes from the URL and is looked up server-side.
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

export async function GET(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const found = await getPublicShop(slug);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const def = pickAgent(found, req.nextUrl.searchParams.get("agent"));
  if (!def) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const token = (await cookies()).get(cookieName(slug))?.value;
  if (!token) return NextResponse.json({ messages: [] }, { headers: noStore });
  const after = req.nextUrl.searchParams.get("after") ?? undefined;
  const rows = await listConversation(found.shop, token, after && /^[0-9a-f-]{36}$/.test(after) ? after : undefined, def.id as ChatAgentId);
  return NextResponse.json(
    { messages: rows.filter((m) => m.role !== "system").map((m) => ({ id: m.id, role: m.role, content: m.content })) },
    { headers: noStore },
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const { slug } = await ctx.params;
  const found = await getPublicShop(slug);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad_request", message: "Type a message first." }, { status: 400, headers: noStore });

  const def = pickAgent(found, parsed.data.agent);
  if (!def) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

  const jar = await cookies();
  let token = jar.get(cookieName(slug))?.value;
  const fresh = !token || !/^[A-Za-z0-9-]{32,80}$/.test(token);
  if (fresh) token = `${crypto.randomUUID()}${crypto.randomUUID()}`;

  const result = await handleCustomerMessage(found.shop, token!, parsed.data.message, { agentId: def.id as ChatAgentId });
  if (!result.ok) {
    const status = result.code === "rate_limited" ? 429 : result.code === "unavailable" ? 503 : 400;
    return NextResponse.json({ error: result.code, message: result.message }, { status, headers: noStore });
  }

  const res = NextResponse.json({ id: result.messageId, reply: result.reply, status: result.status }, { headers: noStore });
  if (fresh) {
    res.cookies.set(cookieName(slug), token!, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  return res;
}
