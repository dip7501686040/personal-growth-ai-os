"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type Msg = { id: string; role: "customer" | "agent" | "owner"; content: string };

/** The customer-facing chat. Polls for replies the shop owner posts after the agent has answered. */
export function ChatWidget({ slug, agent, shopName, subtitle, greeting, initial }: { slug: string; agent: string; shopName: string; subtitle: string; greeting: string; initial: Msg[] }) {
  const [messages, setMessages] = useState<Msg[]>(initial);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const lastId = useRef<string | undefined>(initial.at(-1)?.id);

  const add = useCallback((incoming: Msg[]) => {
    setMessages((cur) => {
      const seen = new Set(cur.map((m) => m.id));
      const next = incoming.filter((m) => !seen.has(m.id));
      return next.length ? [...cur, ...next] : cur;
    });
    const last = incoming.at(-1);
    if (last && !last.id.startsWith("local-")) lastId.current = last.id;
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  // Owner decisions ("your booking is confirmed") arrive while the page is open.
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== "visible" || !lastId.current) return;
      try {
        const r = await fetch(`/api/shop/${slug}/chat?agent=${agent}&after=${lastId.current}`, { cache: "no-store" });
        if (r.ok) add((await r.json()).messages ?? []);
      } catch {
        /* offline: try again next tick */
      }
    };
    const t = setInterval(tick, 6000);
    return () => clearInterval(t);
  }, [slug, agent, add]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    setError(null);
    setText("");
    const local: Msg = { id: `local-${Date.now()}`, role: "customer", content };
    setMessages((cur) => [...cur, local]);
    try {
      const r = await fetch(`/api/shop/${slug}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: content, agent }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMessages((cur) => cur.filter((m) => m.id !== local.id));
        setText(content);
        setError(data.message ?? "Something went wrong. Please try again.");
        return;
      }
      // Replace the optimistic line with the stored messages (so ids are real).
      const sync = await fetch(`/api/shop/${slug}/chat?agent=${agent}`, { cache: "no-store" });
      const all: Msg[] = sync.ok ? ((await sync.json()).messages ?? []) : [];
      if (all.length) {
        setMessages(all);
        lastId.current = all.at(-1)?.id;
      } else {
        add([{ id: data.id, role: "agent", content: data.reply }]);
      }
    } catch {
      setMessages((cur) => cur.filter((m) => m.id !== local.id));
      setText(content);
      setError("Couldn't reach the shop's assistant. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto flex h-svh max-w-xl flex-col bg-background">
      <header className="border-b px-4 py-3">
        <h1 className="text-base font-semibold">{shopName}</h1>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        <Bubble role="agent">{greeting}</Bubble>
        {messages.map((m) => (
          <Bubble key={m.id} role={m.role}>
            {m.content}
          </Bubble>
        ))}
        {sending && <p className="text-xs text-muted-foreground">Typing…</p>}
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
        {role === "owner" && <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">From the shop</p>}
        {children}
      </div>
    </div>
  );
}
