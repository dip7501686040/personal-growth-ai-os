import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { runWorkerFirst, startsWorker, workerFirstPatterns } from "../src/execution-plane/worker/worker-first";

const APP = path.resolve("src/app");
const patterns = runWorkerFirst(APP);

/** Every page and route handler in src/app as a concrete URL path (route groups dropped, dynamic segments filled in). */
function appPaths(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name.startsWith("_") || name.startsWith("@")) continue;
      const seg = /^\(.+\)$/.test(name) ? "" : /^\[\.\.\..+\]$/.test(name) ? "/a/b" : name.startsWith("[") ? "/x" : `/${name}`;
      out.push(...appPaths(full, prefix + seg));
    } else if (/^(page|route)\.(tsx|ts)$/.test(name)) out.push(prefix || "/");
  }
  return out;
}

test("every route in the app still starts the Worker", () => {
  const routes = appPaths(APP);
  assert.ok(routes.length > 30, "found the app's routes");
  for (const r of routes) assert.ok(startsWorker(patterns, r), `${r} must start the Worker`);
  for (const r of ["/api/org/acme/chat", "/api/org/acme/chat/stream", "/o/acme", "/org/acme/usage", "/login", "/auth/callback", "/_next/image"]) {
    assert.ok(startsWorker(patterns, r), r);
  }
});

test("scanner paths and static files never start the Worker, so they don't use the daily request allowance", () => {
  for (const p of ["/wp-login.php", "/.env", "/admin", "/phpmyadmin/index.php", "/xmlrpc.php", "/.git/config", "/robots.txt-x", "/loginx", "/widget.js", "/globe.svg", "/_next/static/chunks/a.js", "/o/_next/static/x.css"]) {
    assert.equal(startsWorker(patterns, p), false, p);
  }
});

test("the allowlist comes from the folders: route groups add no segment, a dynamic top-level segment disables it", () => {
  const list = workerFirstPatterns(APP);
  for (const seg of ["/dashboard", "/login", "/org", "/o", "/api", "/auth", "/business"]) assert.ok(list.includes(seg) && list.includes(`${seg}/*`), seg);
  assert.ok(!list.some((p) => p.includes("(")), "no route-group names in patterns");
  assert.ok(list.includes("/") && list.includes("/favicon.ico"));
});

test("links from before the shop -> organization rename still start the Worker, so their redirects run", () => {
  for (const p of ["/s/raju-salon", "/s/raju-salon/booking_agent", "/shop", "/shop/raju-salon/usage", "/api/shop/raju-salon/chat"]) assert.ok(startsWorker(patterns, p), p);
});
