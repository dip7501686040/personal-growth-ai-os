/**
 * Validates a post-login `next` target so it can only be a path on this app.
 * Anything else (absolute URLs, `//host`, `/\host`, `@host` tricks, junk)
 * falls back to `fallback`. Prevents an open redirect via `?next=`.
 */
export function safeNextPath(raw: string | null, fallback = "/dashboard"): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return fallback;
  }
  try {
    // Resolve against a dummy origin; if it escapes that origin, reject.
    const u = new URL(raw, "http://internal.invalid");
    if (u.origin !== "http://internal.invalid") return fallback;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return fallback;
  }
}
