import type { NextConfig } from "next";

/**
 * Baseline security headers for every response.
 *
 * `frame-ancestors 'self'` / `X-Frame-Options: SAMEORIGIN` block clickjacking
 * while still letting the app embed its own pages (the PDF preview in the
 * applications folder editor is a same-origin iframe).
 *
 * A script-restricting CSP (`script-src` with per-request nonces) is a larger
 * change — Next injects inline scripts — so it's intentionally not set here.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000",
  },
  {
    key: "Content-Security-Policy",
    value:
      "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
];

/**
 * The public organization chat (/o/<organization>) is built to be embedded on an organization's own website through
 * public/widget.js, so it may be framed by any site. It is a customer chat with no login and no
 * app data, so there is nothing to clickjack; everything else keeps the strict headers above.
 */
const embeddableHeaders = securityHeaders
  .filter((h) => h.key !== "X-Frame-Options")
  .map((h) =>
    h.key === "Content-Security-Policy"
      ? { ...h, value: "frame-ancestors *; base-uri 'self'; form-action 'self'; object-src 'none'" }
      : h,
  );

const nextConfig: NextConfig = {
  // Links and embeds that predate the "shop" -> "organization" rename keep working.
  async redirects() {
    return [
      { source: "/s/:path*", destination: "/o/:path*", permanent: true },
      { source: "/shop/:path*", destination: "/org/:path*", permanent: true },
      { source: "/shop", destination: "/org", permanent: true },
      { source: "/api/shop/:path*", destination: "/api/org/:path*", permanent: false },
    ];
  },
  async headers() {
    return [
      // Every path except /o/...
      { source: "/((?!o/).*)", headers: securityHeaders },
      { source: "/o/:path*", headers: embeddableHeaders },
    ];
  },
};

export default nextConfig;
