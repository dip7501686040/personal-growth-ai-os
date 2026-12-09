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

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
