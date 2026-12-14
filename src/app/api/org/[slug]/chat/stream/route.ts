import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getPublicOrganization, pickAgent } from "@/domain/organizations/public";
import { conversationIdFor, turnInFlight, type ChatAgentId } from "@/execution-plane/graph/chat";
import { getTurnDispatcher } from "@/execution-plane/graph/dispatch";
import { bump } from "@/domain/usage/meter";

/**
 * Live hints for one chat ("fetch what's new", "checking availability…", "turn finished") as server-sent
 * events. Read with fetch() rather than EventSource so the embed widget can send its token header.
 * Where there is no push channel (Node, `next dev`) this answers 404 and the page polls instead.
 */

export const dynamic = "force-dynamic";

const TOKEN_RE = /^[A-Za-z0-9-]{32,80}$/;
const noStore = { "cache-control": "no-store" };

export async function GET(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const subscribe = getTurnDispatcher()?.subscribe;
  if (!subscribe) return NextResponse.json({ error: "no_stream" }, { status: 404, headers: noStore });

  const found = await getPublicOrganization(slug);
  const def = found ? pickAgent(found, req.nextUrl.searchParams.get("agent")) : null;
  if (!found || !def) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

  const header = req.headers.get("x-chat-token");
  const fromCookie = (await cookies()).get(`sc_${slug}`)?.value;
  const token = [header, fromCookie].find((t) => t && TOKEN_RE.test(t));
  // No token yet means no conversation yet: nothing to watch (the first reply is read by the POST's follow-up).
  if (!token) return NextResponse.json({ error: "no_conversation" }, { status: 404, headers: noStore });

  const conversationId = await conversationIdFor(found.organization, token, def.id as ChatAgentId);
  if (!conversationId) return NextResponse.json({ error: "no_conversation" }, { status: 404, headers: noStore });

  // A stream is only for following a running turn. With none running there is nothing to watch, and an idle
  // stream would hold a Durable Object awake (and its free-plan duration allowance) for nothing.
  if (!(await turnInFlight(found.organization.id, conversationId))) return NextResponse.json({ error: "no_turn" }, { status: 404, headers: noStore });
  await bump(found.organization.id, { streams: 1 });
  return getTurnDispatcher()!.subscribe!(conversationId, req.signal);
}
