/**
 * Rate limits for every public or open route, in one place.
 *
 * Each rule becomes a Cloudflare Workers Rate Limiting binding (`RL_<NAME>`), declared in cloudflare.config.ts
 * from this table. A binding counts per Cloudflare location and the period can only be 10 or 60 seconds, so
 * these are burst/abuse limits, not exact budgets. Exact per-organization budgets (messages, model calls per day)
 * live in the database — see src/domain/usage.
 */
export const RULES = {
  /** Sending a chat message (each one can start a model run). */
  chat_post: { limit: 10, period: 60, by: "ip" },
  /** Reading a chat (the page polls when no stream is open). Keyed by chat token; `chat_read_ip` is the backstop. */
  chat_poll: { limit: 90, period: 60, by: "token" },
  chat_stream: { limit: 10, period: 60, by: "token" },
  /** Backstop for the two above, so minting fresh tokens doesn't dodge them. */
  chat_read_ip: { limit: 300, period: 60, by: "ip" },
  /** The customer chat page. */
  public_page: { limit: 60, period: 60, by: "ip" },
  /** The read-only JSON for the portfolio site. */
  public_api: { limit: 60, period: 60, by: "ip" },
  /** File downloads (each one reads storage). */
  media_files: { limit: 120, period: 60, by: "ip" },
  /** Meta's WhatsApp webhook. Meta sends from a handful of addresses, so this is generous; it only stops a flood of forged calls. */
  whatsapp_webhook: { limit: 300, period: 60, by: "ip" },
  /** Sign-in, magic-link and password-reset requests. */
  auth: { limit: 10, period: 60, by: "ip" },
} as const satisfies Record<string, { limit: number; period: 10 | 60; by: "ip" | "token" }>;

export type RuleName = keyof typeof RULES;

/** The env name of a rule's binding. */
export const bindingName = (rule: RuleName) => `RL_${rule.toUpperCase()}`;

export type Matched = { rule: RuleName; slug?: string };

/** Which rules apply to a request, from its method and path alone. A request can match more than one. */
export function rulesFor(method: string, pathname: string): Matched[] {
  const m = method.toUpperCase();
  const isRead = m === "GET" || m === "HEAD";

  const chat = /^\/api\/org\/([^/]+)\/chat(\/stream)?\/?$/.exec(pathname);
  if (chat) {
    const slug = chat[1];
    if (chat[2]) return isRead ? [{ rule: "chat_stream", slug }, { rule: "chat_read_ip", slug }] : [];
    if (m === "POST") return [{ rule: "chat_post", slug }];
    return isRead ? [{ rule: "chat_poll", slug }, { rule: "chat_read_ip", slug }] : [];
  }

  const page = /^\/(?:o|s)\/([^/]+)/.exec(pathname);
  if (page) return isRead ? [{ rule: "public_page", slug: page[1] }] : [];

  if (pathname === "/api/whatsapp/webhook") return m === "POST" || isRead ? [{ rule: "whatsapp_webhook" }] : [];

  if (pathname.startsWith("/api/public/")) return isRead ? [{ rule: "public_api" }] : [];
  if (pathname.startsWith("/api/media-files/")) return isRead ? [{ rule: "media_files" }] : [];

  if ((pathname === "/login" || pathname === "/reset-password") && m === "POST") return [{ rule: "auth" }];
  if ((pathname === "/auth/callback" || pathname === "/auth/confirm") && isRead) return [{ rule: "auth" }];

  return [];
}

/**
 * Largest request body, in bytes, accepted before the app reads it. Reading a huge body costs CPU time on
 * the Free plan (10 ms a request) even when the request is then refused.
 */
export function bodyLimitFor(method: string, pathname: string): number | null {
  if (method.toUpperCase() !== "POST") return null;
  if (/^\/api\/org\/[^/]+\/chat\/?$/.test(pathname)) return 8 * 1024; // a message is at most 2,000 characters
  if (pathname === "/api/whatsapp/webhook") return 512 * 1024; // Meta's calls are small JSON; this only stops a huge forged body
  if (pathname === "/login" || pathname === "/reset-password") return 32 * 1024;
  return null;
}
