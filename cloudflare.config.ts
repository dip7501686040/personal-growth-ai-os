import { resolve } from "node:path";
import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import { CRON_JOBS } from "./src/execution-plane/worker/cron.ts";
import { RULES, bindingName, type RuleName } from "./src/lib/ratelimit/rules.ts";
import { runWorkerFirst } from "./src/execution-plane/worker/worker-first.ts";

/**
 * Cloudflare Worker config for the app (vinext on Workers).
 *
 * Every server-side variable src/lib/env.ts reads must be declared here, or the
 * Worker won't see it. Secrets are `bindings.secret()` — their values are set
 * outside this file (`.dev.vars` locally; Cloudflare dashboard / `cf` for deploys).
 * `NEXT_PUBLIC_*` values are inlined at build time and are not declared.
 */
const secret = () => bindings.secret();

// Secrets that are always declared: the app needs these to run.
//
// Optional secrets are opt-in. A declared secret that isn't supplied at deploy
// time makes `cf deploy` try to inherit it from a previous version, which fails
// on a first deploy ("cannot inherit bindings: no previous version exists").
// So only declare the optional ones you actually have a value for:
//   CF_OPTIONAL_SECRETS=OPENAI_API_KEY,GITHUB_TOKEN pnpm build:vinext
// and include the same keys in the --secrets-file you deploy with.
const OPTIONAL_SECRETS = [
  "DEMO_EMAIL",
  "DEMO_PASSWORD",
  "DEMO_USER_ID",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GITHUB_TOKEN",
  "ADZUNA_APP_ID",
  "ADZUNA_APP_KEY",
  "SERPAPI_KEY",
  "CLOUDINARY_URL",
] as const;
const wanted = new Set(
  (process.env.CF_OPTIONAL_SECRETS ?? "").split(",").map((k) => k.trim()),
);
const optionalSecrets = Object.fromEntries(
  OPTIONAL_SECRETS.filter((k) => wanted.has(k)).map((k) => [k, secret()]),
);

// Optional: create a Hyperdrive config for the Supabase *session pooler* URL
// (`cf hyperdrive create ...`), then set HYPERDRIVE_ID when building/deploying.
// Without it the Worker connects straight to DATABASE_URL.
const hyperdrive = process.env.HYPERDRIVE_ID
  ? {
      HYPERDRIVE: bindings.hyperdrive({
        id: process.env.HYPERDRIVE_ID,
        dev: { connectionString: process.env.DATABASE_URL },
      }),
    }
  : {};

// One Workers Rate Limiting binding per rule in src/lib/ratelimit/rules.ts (RL_CHAT_POST, ...). The Worker falls
// back to a per-isolate counter if a binding is missing. If a deploy rejects them, redeploy with CF_RATELIMIT=off.
const rateLimits =
  process.env.CF_RATELIMIT === "off"
    ? {}
    : Object.fromEntries(
        (Object.keys(RULES) as RuleName[]).map((rule, i) => [
          bindingName(rule),
          bindings.rateLimit({ namespace: String(7100 + i), simple: { limit: RULES[rule].limit, period: RULES[rule].period } }),
        ]),
      );

export default defineConfig({
  worker: defineWorker({
    name: "personal-growth-ai-os",
    entrypoint: "./src/execution-plane/worker/app.ts",
    compatibilityDate: "2026-12-10",
    // process.env + node:* modules (crypto, buffer, ...) for Drizzle / postgres / AWS SDK.
    compatibilityFlags: ["nodejs_compat"],
    // Workers Logs: keeps console output (the `[whatsapp]` webhook lines) so it shows in the dashboard and `cf observability tail`.
    observability: { enabled: true },
    // Durable agent turns (src/execution-plane/worker/agent-workflow.ts). The Worker starts instances through
    // `exports.AgentTurnWorkflow` — no separate binding is needed for its own Workflow.
    exports: {
      default: exports.worker({}),
      AgentTurnWorkflow: exports.workflow({ name: "agent-turn" }),
      // Live chat streams (src/execution-plane/worker/chat-channel.ts). Holds no data, so SQLite storage is only the plan default.
      ChatChannel: exports.durableObject({ storage: "sqlite" }),
    },
    // Replaces vercel.json: one Cron Trigger per job (src/execution-plane/worker/cron.ts).
    triggers: CRON_JOBS.map((j) => triggers.scheduled({ schedule: j.schedule })),
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      // Only the app's own routes start the Worker (src/execution-plane/worker/worker-first.ts). Static files and
      // every other path are answered by assets: free, unlimited, and not counted toward the Free plan's
      // 100,000 Worker requests a day — so scanner and bot noise on random URLs costs nothing.
      runWorkerFirst: runWorkerFirst(resolve("src/app")),
    },
    env: {
      ASSETS: bindings.assets(),
      // Data cache for `revalidate`/`revalidatePath` (vinext KV adapter, see vite.config.ts).
      // Namespace created by the first deploy attempt (personal-growth-ai-os-vinext-kv-cache).
      // Pinning the id stops `cf deploy` trying to create it again.
      VINEXT_KV_CACHE: bindings.kv({ id: "0aacf4b0a9a54e2292a7b01141753bf0" }),
      ...hyperdrive,
      ...rateLimits,

      // core
      DATABASE_URL: secret(),
      SUPABASE_SECRET_KEY: secret(),
      APP_URL: secret(),
      ALLOWED_EMAILS: secret(),
      CRON_SECRET: secret(),
      OWNER_USER_ID: secret(),

      // demo account budget
      DEMO_LLM_CALLS_PER_DAY: secret(),

      // LLM / embeddings
      GEMINI_API_KEY: secret(),
      EMBEDDINGS_PROVIDER: secret(),

      // R2 storage
      R2_ACCOUNT_ID: secret(),
      R2_ACCESS_KEY_ID: secret(),
      R2_SECRET_ACCESS_KEY: secret(),
      R2_BUCKET: secret(),
      R2_FILES_BUCKET: secret(),

      // WhatsApp (Business → WhatsApp). Set these with `cf workers secrets update`
      // BEFORE the first deploy that declares them, so the deploy can inherit them.
      WHATSAPP_ACCESS_TOKEN: secret(),
      WHATSAPP_APP_SECRET: secret(),
      WHATSAPP_VERIFY_TOKEN: secret(),
      WHATSAPP_WABA_ID: secret(),

      ...optionalSecrets,
    },
  }),
});
