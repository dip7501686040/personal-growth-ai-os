import { bindings, defineConfig, defineWorker, triggers } from "cf/config";
import { CRON_JOBS } from "./worker/cron.ts";

/**
 * Cloudflare Worker config for the app (vinext on Workers).
 *
 * Every server-side variable src/lib/env.ts reads must be declared here, or the
 * Worker won't see it. Secrets are `bindings.secret()` — their values are set
 * outside this file (`.dev.vars` locally; Cloudflare dashboard / `cf` for deploys).
 * `NEXT_PUBLIC_*` values are inlined at build time and are not declared.
 */
const secret = () => bindings.secret();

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

export default defineConfig({
  worker: defineWorker({
    name: "personal-growth-ai-os",
    entrypoint: "./worker/app.ts",
    compatibilityDate: "2026-12-10",
    // process.env + node:* modules (crypto, buffer, ...) for Drizzle / postgres / AWS SDK.
    compatibilityFlags: ["nodejs_compat"],
    // Replaces vercel.json: one Cron Trigger per job (worker/cron.ts).
    triggers: CRON_JOBS.map((j) => triggers.scheduled({ schedule: j.schedule })),
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      // Data cache for `revalidate`/`revalidatePath` (vinext KV adapter, see vite.config.ts).
      VINEXT_KV_CACHE: bindings.kv(),
      ...hyperdrive,

      // core
      DATABASE_URL: secret(),
      SUPABASE_SECRET_KEY: secret(),
      APP_URL: secret(),
      ALLOWED_EMAILS: secret(),
      CRON_SECRET: secret(),
      OWNER_USER_ID: secret(),

      // demo account
      DEMO_EMAIL: secret(),
      DEMO_PASSWORD: secret(),
      DEMO_USER_ID: secret(),
      DEMO_LLM_CALLS_PER_DAY: secret(),

      // LLM providers
      GEMINI_API_KEY: secret(),
      OPENAI_API_KEY: secret(),
      ANTHROPIC_API_KEY: secret(),
      EMBEDDINGS_PROVIDER: secret(),

      // connectors
      GITHUB_TOKEN: secret(),
      ADZUNA_APP_ID: secret(),
      ADZUNA_APP_KEY: secret(),
      SERPAPI_KEY: secret(),
      R2_ACCOUNT_ID: secret(),
      R2_ACCESS_KEY_ID: secret(),
      R2_SECRET_ACCESS_KEY: secret(),
      R2_BUCKET: secret(),
      R2_FILES_BUCKET: secret(),
      CLOUDINARY_URL: secret(),
    },
  }),
});
