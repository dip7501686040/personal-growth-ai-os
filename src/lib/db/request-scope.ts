import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request database scope. On Cloudflare Workers a TCP connection opened
 * while handling one request can't be reused by another ("Cannot perform I/O on
 * behalf of a different request"), so the Worker entry (src/execution-plane/worker/app.ts) wraps
 * each request in a scope that carries its own connection string and lazily
 * owns one Drizzle client. Outside a scope (Node scripts, `next dev`) the shared
 * singleton in ./index.ts is used instead.
 */
export interface DbScope {
  /** Hyperdrive connection string when bound, else DATABASE_URL. */
  connectionString: string;
  /** Created on first use by ./index.ts. */
  db?: unknown;
}

// Kept on globalThis: vinext bundles the entry (ssr) and the route handlers
// (rsc) as separate module graphs, each with its own copy of this file. A
// module-level AsyncLocalStorage would then be two different instances and the
// handlers would never see the scope the entry set.
const KEY = Symbol.for("personal-growth-ai-os.dbScope");
const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<DbScope> | undefined>;
const storage = (g[KEY] ??= new AsyncLocalStorage<DbScope>());

export function runWithDbScope<T>(connectionString: string, fn: () => T): T {
  return storage.run({ connectionString }, fn);
}

export function getDbScope(): DbScope | undefined {
  return storage.getStore();
}
