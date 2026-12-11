/**
 * Worker entry for the app (referenced by cloudflare.config.ts).
 *
 * - fetch: wraps vinext's handler so every request runs inside a database
 *   scope. Workers can't share a Postgres connection between requests, so each
 *   request gets its own client, pointed at Hyperdrive when it's bound and at
 *   DATABASE_URL otherwise. See src/lib/db/request-scope.ts.
 * - scheduled: a Cron Trigger fires → call the matching /api/cron/<job> route
 *   in-process with the CRON_SECRET, so the job logic stays in one place.
 */
import vinext from "vinext/server/fetch-handler";
import { runWithDbScope } from "../src/lib/db/request-scope";
import { jobForSchedule } from "./cron";

interface Env {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
  CRON_SECRET?: string;
  APP_URL?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface FetchHandler {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
}

const inner = vinext as unknown as FetchHandler;

function withDb<T>(env: Env, fn: () => T): T {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  return connectionString ? runWithDbScope(connectionString, fn) : fn();
}

const worker = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withDb(env, () => inner.fetch(request, env, ctx));
  },

  async scheduled(
    controller: { cron: string; scheduledTime: number },
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const job = jobForSchedule(controller.cron);
    if (!job) {
      console.error(`[cron] no job registered for schedule "${controller.cron}"`);
      return;
    }
    if (!env.CRON_SECRET) {
      console.error(`[cron] CRON_SECRET is not set — skipping ${job}`);
      return;
    }
    const base = env.APP_URL ?? "https://cron.invalid";
    const request = new Request(`${base}/api/cron/${job}`, {
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    });
    const res = await withDb(env, () => inner.fetch(request, env, ctx));
    if (!res.ok) {
      console.error(`[cron] ${job} failed: HTTP ${res.status} ${await res.text()}`);
    }
  },
};

export default worker;
