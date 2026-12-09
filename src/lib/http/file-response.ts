/**
 * Response headers for streaming a stored file (R2) back to the browser.
 *
 * These files are served from the app's own origin, next to the session
 * cookie, and some are generated from untrusted input (scraped job
 * descriptions → LLM → HTML résumé). So:
 *  - HTML/SVG get `Content-Security-Policy: sandbox` — no scripts, opaque
 *    origin — so a hostile file can't act as the signed-in user.
 *  - `nosniff` stops the browser re-interpreting a file as something else.
 *  - The filename is escaped so it can't break out of the header.
 *
 * PDFs and raster images are left unsandboxed on purpose: Chrome refuses to
 * render a PDF delivered with a sandbox CSP.
 */
const ACTIVE_CONTENT = /\.(html?|svg|xhtml?|xml)$/i;

function dispositionFilename(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\;]/g, "_");
  return `filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function fileResponseHeaders(opts: {
  filename: string;
  contentType: string;
  inline: boolean;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": opts.contentType,
    "Content-Disposition": `${opts.inline ? "inline" : "attachment"}; ${dispositionFilename(opts.filename)}`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (ACTIVE_CONTENT.test(opts.filename)) {
    headers["Content-Security-Policy"] = "sandbox";
  }
  return headers;
}
