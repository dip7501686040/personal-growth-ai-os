/**
 * One Durable Object per conversation, holding the open SSE streams of the browsers watching it.
 * The Worker request that serves `GET /api/shop/<slug>/chat/stream` forwards to `/subscribe`;
 * the Workflow (and owner actions) call `/publish`. Nothing is stored: if the object is evicted,
 * clients reconnect and read the database.
 */
import { DurableObject } from "cloudflare:workers";
import { SseHub, type ChatEvent } from "../graph/sse-hub";

export class ChatChannel extends DurableObject {
  private hub = new SseHub();

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/subscribe") return this.hub.subscribe(request.signal);
    if (pathname === "/publish" && request.method === "POST") {
      this.hub.publish((await request.json()) as ChatEvent);
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }
}
