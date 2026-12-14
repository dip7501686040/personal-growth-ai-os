"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type Msg = { id: string; role: "customer" | "agent" | "owner"; content: string };

/** The customer-facing chat. Polls for replies the organization owner posts after the agent has answered. */
export function ChatWidget({ slug, agent, organizationName, subtitle, greeting, initial, layout = "page" }: { slug: string; agent: string; organizationName: string; subtitle: string; greeting: string; initial: Msg[]; /** page: fills the screen (embed iframe, chat-only link). panel: a fixed-height box inside a website. */ layout?: "page" | "panel" }) {
  const [messages, setMessages] = useState<Msg[]>(initial);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const tokenKey = `sc_${slug}`;
  // Embedded on another site the browser drops our cookie, so the widget also keeps the chat token itself.
  const authHeaders = useCallback((): Record<string, string> => {
    try {
      const t = localStorage.getItem(tokenKey);
      return t ? { "x-chat-token": t } : {};
    } catch {
      return {};
    }
  }, [tokenKey]);
  const lastId = useRef<string | undefined>(initial.at(-1)?.id);
  // While a message is being sent, `send` does the reading; the background poll would only race it.
  const sendingRef = useRef(false);

  const add = useCallback((incoming: Msg[]) => {
    setMessages((cur) => {
      const seen = new Set(cur.map((m) => m.id));
      const next = incoming.filter((m) => !seen.has(m.id));
      if (!next.length) return cur;
      // The server's copy of a message we showed optimistically replaces it, so it never appears twice.
      const mine = new Set(next.filter((m) => m.role === "customer").map((m) => m.content));
      return [...cur.filter((m) => !(m.id.startsWith("local-") && mine.has(m.content))), ...next];
    });
    const last = incoming.at(-1);
    if (last && !last.id.startsWith("local-")) lastId.current = last.id;
  }, []);

  // Embedded: the server-rendered page had no cookie to read, so load the saved conversation here.
  useEffect(() => {
    if (initial.length > 0 || !authHeaders()["x-chat-token"]) return;
    fetch(`/api/org/${slug}/chat?agent=${agent}`, { cache: "no-store", headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const all: Msg[] = d?.messages ?? [];
        if (all.length) {
          setMessages(all);
          lastId.current = all.at(-1)?.id;
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  // Owner decisions ("your booking is confirmed") arrive while the page is open. Every check is a request to the
  // Worker, and the Free plan allows 100,000 a day in total — so a page left open must not poll forever: the wait
  // grows from 6 s to 2 min, and checking stops after 10 minutes without the visitor doing anything. Any
  // activity (focus, a tap, a keypress, coming back to the tab) starts it again.
  useEffect(() => {
    const FIRST_MS = 6_000;
    const MAX_MS = 120_000;
    const IDLE_STOP_MS = 10 * 60_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = FIRST_MS;
    let lastActive = Date.now();
    let stopped = false;
    let busy = false;

    const check = async () => {
      timer = undefined;
      if (busy) return;
      busy = true;
      if (Date.now() - lastActive > IDLE_STOP_MS) {
        stopped = true; // wakes on the next activity
        busy = false;
        return;
      }
      let changed = false;
      if (document.visibilityState === "visible" && lastId.current && !sendingRef.current) {
        try {
          const r = await fetch(`/api/org/${slug}/chat?agent=${agent}&after=${lastId.current}`, { cache: "no-store", headers: authHeaders() });
          if (r.ok) {
            const incoming: Msg[] = (await r.json()).messages ?? [];
            changed = incoming.length > 0;
            add(incoming);
          }
        } catch {
          /* offline: try again later */
        }
      }
      busy = false;
      wait = changed ? FIRST_MS : Math.min(MAX_MS, wait * 2);
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, wait);
    };

    const activity = () => {
      lastActive = Date.now();
      wait = FIRST_MS;
      if (stopped || !timer) {
        stopped = false;
        if (timer) clearTimeout(timer);
        timer = setTimeout(check, FIRST_MS);
      }
    };

    timer = setTimeout(check, FIRST_MS);
    const events = ["pointerdown", "keydown", "focus", "visibilitychange"] as const;
    for (const e of events) window.addEventListener(e, activity);
    document.addEventListener("visibilitychange", activity);
    return () => {
      if (timer) clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, activity);
      document.removeEventListener("visibilitychange", activity);
    };
  }, [slug, agent, add, authHeaders]);

  /** Reads the chat's server-sent events with fetch (EventSource can't carry the embed's token header). */
  async function openStream(
    signal: AbortSignal,
    onOpen: () => void,
    onEvent: (e: { type: "sync" | "done" } | { type: "status"; text: string }) => void,
    onClose: () => void,
  ) {
    try {
      const res = await fetch(`/api/org/${slug}/chat/stream?agent=${agent}`, { headers: authHeaders(), cache: "no-store", signal });
      if (!res.ok || !res.body) return;
      onOpen();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).split("\n").find((l) => l.startsWith("data: "));
          buf = buf.slice(i + 2);
          if (line) {
            try {
              onEvent(JSON.parse(line.slice(6)));
            } catch {
              /* ignore a malformed frame */
            }
          }
        }
      }
    } catch {
      /* aborted or offline: the caller keeps polling */
    } finally {
      onClose();
    }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    sendingRef.current = true;
    setError(null);
    setText("");
    const local: Msg = { id: `local-${Date.now()}`, role: "customer", content };
    setMessages((cur) => [...cur, local]);
    try {
      const r = await fetch(`/api/org/${slug}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify({ message: content, agent }),
      });
      const data = await r.json().catch(() => ({}));
      if (data.token) {
        try {
          localStorage.setItem(tokenKey, data.token);
        } catch {
          /* private mode: the cookie still works outside an embed */
        }
      }
      if (!r.ok) {
        setMessages((cur) => cur.filter((m) => m.id !== local.id));
        setText(content);
        setError(data.message ?? "Something went wrong. Please try again.");
        return;
      }
      // The turn may run in the background (202). Read the stored messages until the agent's reply is the
      // last one. A live stream (progress text, "reply ready") wakes this loop early; if the stream isn't
      // available the loop simply polls, so the stream is never required for correctness.
      const processing = r.status === 202;
      const readAll = async (): Promise<Msg[]> => {
        const sync = await fetch(`/api/org/${slug}/chat?agent=${agent}`, { cache: "no-store", headers: authHeaders() });
        const all: Msg[] = sync.ok ? ((await sync.json()).messages ?? []) : [];
        if (all.length) {
          setMessages(all);
          lastId.current = all.at(-1)?.id;
        }
        return all;
      };
      const stop = new AbortController();
      let live = false;
      let wake: (() => void) | null = null;
      if (processing) void openStream(stop.signal, () => (live = true), (ev) => {
        if (ev.type === "status") setStatus(ev.text);
        else wake?.();
      }, () => (live = false));
      try {
        const deadline = Date.now() + 90_000;
        for (;;) {
          const all = await readAll();
          const answered = all.length > 0 && all[all.length - 1].role !== "customer";
          if (!processing || answered) {
            if (!all.length) add([{ id: data.id, role: "agent", content: data.reply }]);
            break;
          }
          if (Date.now() > deadline) {
            setError("This is taking longer than usual. Your message was received — the reply will appear here.");
            break;
          }
          // Streaming: check again on the next hint (or every 5 s as a safety net); otherwise poll.
          await new Promise<void>((res) => {
            const t = setTimeout(res, live ? 5000 : 1500);
            wake = () => {
              clearTimeout(t);
              res();
            };
          });
        }
      } finally {
        stop.abort();
        setStatus(null);
      }
    } catch {
      setMessages((cur) => cur.filter((m) => m.id !== local.id));
      setText(content);
      setError("Couldn't reach the business's assistant. Check your connection and try again.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <div className={layout === "panel" ? "flex h-[560px] flex-col bg-background" : "mx-auto flex h-svh max-w-xl flex-col bg-background"}>
      <header className="border-b px-4 py-3">
        {layout === "panel" ? <h2 className="text-base font-semibold">{organizationName}</h2> : <h1 className="text-base font-semibold">{organizationName}</h1>}
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        <Bubble role="agent">{greeting}</Bubble>
        {messages.map((m) => (
          <Bubble key={m.id} role={m.role}>
            {m.content}
          </Bubble>
        ))}
        {sending && <p className="text-xs text-muted-foreground">{status ?? "Typing…"}</p>}
        <div ref={endRef} />
      </div>
      <form onSubmit={send} className="border-t p-3">
        {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
        <div className="flex gap-2">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={600}
            placeholder="Type your message…"
            aria-label="Your message"
            className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" disabled={sending || !text.trim()}>
            Send
          </Button>
        </div>
      </form>
    </div>
  );
}

function Bubble({ role, children }: { role: Msg["role"]; children: React.ReactNode }) {
  const mine = role === "customer";
  return (
    <div className={mine ? "flex justify-end" : "flex justify-start"}>
      <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${mine ? "bg-primary text-primary-foreground" : role === "owner" ? "border border-primary/40 bg-muted" : "bg-muted"}`}>
        {role === "owner" && <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">From the business</p>}
        {children}
      </div>
    </div>
  );
}
