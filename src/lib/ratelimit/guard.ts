import { RULES, bindingName, bodyLimitFor, rulesFor, type RuleName } from "./rules";

/** The shape of a Workers Rate Limiting binding. */
export interface EdgeLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

const TOKEN_RE = /^[A-Za-z0-9-]{32,80}$/;

/** The caller's address: Cloudflare's header at the edge, else the first forwarded hop. */
export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}

/** A chat's token from its header or cookie, if it looks like one; otherwise the caller's address. */
function tokenOrIp(req: Request, slug: string | undefined): string {
  const header = req.headers.get("x-chat-token");
  if (header && TOKEN_RE.test(header)) return `t:${header}`;
  const cookie = slug ? new RegExp(`(?:^|;\\s*)sc_${slug.replace(/[^\w-]/g, "")}=([A-Za-z0-9-]+)`).exec(req.headers.get("cookie") ?? "")?.[1] : undefined;
  return cookie && TOKEN_RE.test(cookie) ? `t:${cookie}` : `ip:${clientIp(req)}`;
}

/**
 * Fallback counter for where there is no binding (local runs, tests, a Worker deployed without them). It is
 * per isolate, so it only slows a flood down — the bindings are the real limit.
 */
const windows = new Map<string, { start: number; n: number }>();
const MAX_KEYS = 5000;

function memoryAllows(rule: RuleName, key: string, now: number): boolean {
  const { limit, period } = RULES[rule];
  const id = `${rule}|${key}`;
  const w = windows.get(id);
  if (!w || now - w.start >= period * 1000) {
    if (windows.size >= MAX_KEYS) for (const [k, v] of windows) if (now - v.start >= 60_000) windows.delete(k);
    if (windows.size >= MAX_KEYS) windows.clear(); // under a flood of new keys, forget rather than grow
    windows.set(id, { start: now, n: 1 });
    return true;
  }
  w.n++;
  return w.n <= limit;
}

export function resetMemoryLimiter() {
  windows.clear();
}

export type GuardOptions = {
  /** The Worker's env: bindings are looked up on it as `RL_<RULE>`. */
  env?: Record<string, unknown>;
  /** Called (not awaited) for a blocked request that belongs to an organization, so its Usage page can show it. */
  onBlocked?: (slug: string) => void;
  now?: number;
};

/**
 * Returns a 429 for a request that is over a limit, or null to let it through. A limiter that errors lets
 * the request through: failing closed would take the whole app down with the limiter.
 */
export async function rateLimited(req: Request, opts: GuardOptions = {}): Promise<Response | null> {
  const url = new URL(req.url);

  // Oversized bodies are refused before anything reads them.
  const maxBody = bodyLimitFor(req.method, url.pathname);
  const declared = Number(req.headers.get("content-length"));
  if (maxBody !== null && Number.isFinite(declared) && declared > maxBody) {
    const headers = { "cache-control": "no-store" };
    return url.pathname.startsWith("/api/")
      ? Response.json({ error: "too_large", message: "That message is too long." }, { status: 413, headers })
      : new Response("Request too large.", { status: 413, headers });
  }

  const matched = rulesFor(req.method, url.pathname);
  if (matched.length === 0) return null;

  for (const { rule, slug } of matched) {
    const key = RULES[rule].by === "token" ? tokenOrIp(req, slug) : `ip:${clientIp(req)}`;
    let allowed = true;
    try {
      const binding = opts.env?.[bindingName(rule)] as EdgeLimiter | undefined;
      allowed = binding ? (await binding.limit({ key })).success : memoryAllows(rule, key, opts.now ?? Date.now());
    } catch {
      allowed = true;
    }
    if (allowed) continue;

    if (slug) opts.onBlocked?.(slug);
    const retry = String(RULES[rule].period);
    const headers = { "retry-after": retry, "cache-control": "no-store" };
    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "rate_limited", message: "Too many requests. Please slow down and try again in a minute." }, { status: 429, headers });
    }
    return new Response("Too many requests. Please try again in a minute.", { status: 429, headers: { ...headers, "content-type": "text/plain; charset=utf-8" } });
  }
  return null;
}
