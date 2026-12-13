/**
 * Fan-out of small server-sent events to the browsers watching one conversation.
 *
 * Events are only *hints* ({"type":"sync"} = "fetch what's new", {"type":"status"} = progress text,
 * {"type":"done"} = the turn is over). Message text never travels over the stream: the database stays the
 * single source of truth, and a client that missed an event, or never had a stream, loses nothing — it
 * reads `GET /chat?after=…`. This class has no Cloudflare dependency; src/execution-plane/worker/chat-channel.ts hosts it in a
 * Durable Object (one per conversation) so the Workflow and the request that holds the stream can meet.
 */

export type ChatEvent = { type: "sync" } | { type: "status"; text: string } | { type: "done" };

const HEARTBEAT_MS = 15_000;
const MAX_STREAM_MS = 2 * 60_000;
/** One person needs one stream (two tabs, three at most); more is a script holding the Durable Object awake. */
const MAX_SUBSCRIBERS = 3;

const frame = (e: ChatEvent) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;

export class SseHub {
  private subs = new Set<{ send: (chunk: string) => void; close: () => void }>();
  private timer: ReturnType<typeof setInterval> | undefined;

  get size() {
    return this.subs.size;
  }

  /** A streaming response that stays open until the client leaves, the turn is `done`, or MAX_STREAM_MS passes. */
  subscribe(signal?: AbortSignal): Response {
    if (this.subs.size >= MAX_SUBSCRIBERS) return new Response(null, { status: 429, headers: { "retry-after": "30" } });
    const enc = new TextEncoder();
    let sub: { send: (chunk: string) => void; close: () => void };
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (ctrl) => {
        let closed = false;
        sub = {
          send: (chunk) => {
            if (!closed) ctrl.enqueue(enc.encode(chunk));
          },
          close: () => {
            if (closed) return;
            closed = true;
            clearTimeout(killTimer);
            this.subs.delete(sub);
            if (this.subs.size === 0) this.stopHeartbeat();
            try {
              ctrl.close();
            } catch {
              /* already closed */
            }
          },
        };
        this.subs.add(sub);
        this.startHeartbeat();
        sub.send(": connected\n\n");
        killTimer = setTimeout(() => sub.close(), MAX_STREAM_MS);
        signal?.addEventListener("abort", () => sub.close());
      },
      cancel: () => sub?.close(),
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
      },
    });
  }

  /** Sends to everyone watching. A `done` also ends their streams (they reconnect for the next turn). */
  publish(e: ChatEvent) {
    const out = frame(e);
    for (const s of [...this.subs]) {
      s.send(out);
      if (e.type === "done") s.close();
    }
  }

  private startHeartbeat() {
    this.timer ??= setInterval(() => {
      for (const s of this.subs) s.send(": ping\n\n");
    }, HEARTBEAT_MS);
  }
  private stopHeartbeat() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Reads an SSE response body into events (used by tests; the browser has its own tiny parser). */
export function parseSseFrames(text: string): ChatEvent[] {
  return text
    .split("\n\n")
    .flatMap((block) => {
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      return data ? [JSON.parse(data.slice(6)) as ChatEvent] : [];
    });
}
