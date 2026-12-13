/**
 * Worker entry for the app (referenced by cloudflare.config.ts). The agent runtime's Cloudflare adapters
 * (Workflow, Durable Object, dispatcher) live next to it in this folder.
 *
 * - fetch: wraps vinext's handler so every request runs inside a database
 *   scope. Workers can't share a Postgres connection between requests, so each
 *   request gets its own client, pointed at Hyperdrive when it's bound and at
 *   DATABASE_URL otherwise. See src/lib/db/request-scope.ts.
 * - rate limits: public routes are checked first (src/lib/ratelimit); an over-limit request gets a 429 here.
 * - scheduled: a Cron Trigger fires → call the matching /api/cron/<job> route
 *   in-process with the CRON_SECRET, so the job logic stays in one place.
 */
import vinext from "vinext/server/fetch-handler";
import { runWithDbScope } from "../../lib/db/request-scope";
import { rateLimited } from "../../lib/ratelimit/guard";
import { recordBlocked } from "../../domain/usage/blocked";
import { registerCloudflareDispatcher } from "./dispatcher";
import { jobForSchedule } from "./cron";

// Classes the Worker must export from its entry module (declared in cloudflare.config.ts).
export { AgentTurnWorkflow } from "./agent-workflow";
export { ChatChannel } from "./chat-channel";

// Chat turns run as Workflow instances; live hints go through a Durable Object per conversation.
registerCloudflareDispatcher();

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
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Burst limits on every public route, before any page, database or model work (see src/lib/ratelimit/rules.ts).
    const limited = await rateLimited(request, {
      env: env as unknown as Record<string, unknown>,
      onBlocked: (slug) => ctx.waitUntil(withDb(env, () => recordBlocked(slug))),
    });
    if (limited) return limited;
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
