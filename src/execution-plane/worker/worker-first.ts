import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * Which paths start the Worker. Everything else is answered by static assets, which are free and don't
 * count toward the Free plan's 100,000 Worker requests a day — so the random paths that scanners and bots
 * try on any public address (`/wp-login.php`, `/.env`, `/admin`…) cost nothing.
 *
 * The list is built from the app's own folders, so a new top-level route is picked up on the next build.
 * (cloudflare.config.ts calls this; test/worker-first.test.ts checks every route in the app is covered.)
 */

/** Files at the top of src/app that Next serves at a fixed path. */
const ROOT_FILE_PATHS: Record<string, string> = {
  "favicon.ico": "/favicon.ico",
  "robots.ts": "/robots.txt",
  "robots.txt": "/robots.txt",
  "sitemap.ts": "/sitemap.xml",
  "sitemap.xml": "/sitemap.xml",
  "manifest.ts": "/manifest.webmanifest",
  "manifest.json": "/manifest.json",
};

/** Paths served from the assets folder without the Worker, even though a pattern above would match them. */
export const STATIC_EXCLUSIONS = ["!/_next/static/*", "!/*/_next/static/*", "!/widget.js", "!/*.svg"] as const;

/** Paths that only redirect (next.config.ts), so they aren't folders in src/app but must still start the Worker. */
export const LEGACY_PREFIXES = ["/s", "/shop"] as const;

export function workerFirstPatterns(appDir: string): string[] {
  const patterns = new Set<string>(["/", "/_next/*"]);
  for (const entry of readdirSync(appDir, { withFileTypes: true })) {
    const name = entry.name;
    if (entry.isFile()) {
      const fixed = ROOT_FILE_PATHS[name];
      if (fixed) patterns.add(fixed);
      continue;
    }
    if (name.startsWith("_") || name.startsWith("@")) continue; // private folders, parallel slots
    if (/^\(.+\)$/.test(name)) {
      // A route group adds no path segment: its children sit at the top level.
      for (const p of workerFirstPatterns(path.join(appDir, name))) patterns.add(p);
      continue;
    }
    if (name.startsWith("[")) return ["/*"]; // a top-level dynamic segment can match anything: no allowlist possible
    patterns.add(`/${name}`);
    patterns.add(`/${name}/*`);
  }
  return [...patterns];
}

/** The full `run_worker_first` value: the allowlist, then the static exclusions. */
export function runWorkerFirst(appDir: string): string[] {
  const allow = [...workerFirstPatterns(appDir), ...LEGACY_PREFIXES.flatMap((p) => [p, `${p}/*`])];
  return allow.includes("/*") ? ["/*", ...STATIC_EXCLUSIONS] : [...allow, ...STATIC_EXCLUSIONS];
}

/** Cloudflare's matching: `*` matches anything (including `/`); a `!` pattern that matches always wins. */
export function startsWorker(patterns: readonly string[], pathname: string): boolean {
  const matches = (pat: string) => new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(pathname);
  if (patterns.some((p) => p.startsWith("!") && matches(p.slice(1)))) return false;
  return patterns.some((p) => !p.startsWith("!") && matches(p));
}
