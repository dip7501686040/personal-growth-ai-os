import { z } from "zod";

/**
 * Server-side environment validation. Import this only from server code
 * (Server Components, Route Handlers, Server Actions, proxy, scripts).
 * Never import from a "use client" module.
 */

/**
 * Public base URL of the app, used to build the magic-link redirect.
 * Always set APP_URL explicitly in production (e.g. https://app.example.com);
 * only local development falls back to localhost, so a missing value in
 * production fails loudly instead of emailing localhost magic links.
 */
function resolveAppUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL;
  if (process.env.NODE_ENV === "production") {
    throw new Error("APP_URL is required in production (e.g. https://app.example.com).");
  }
  return "http://localhost:3000";
}

const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  SUPABASE_SECRET_KEY: z.string().min(1),
  // Postgres connection string used by Drizzle. Point this at the Supabase
  // session pooler (port 5432) in every environment — see src/lib/db/index.ts.
  DATABASE_URL: z.string().min(1),
  APP_URL: z.url(),
  // Comma-separated list of emails permitted to sign in (single-user app).
  ALLOWED_EMAILS: z.string().min(1),
  // AI providers — optional; agents degrade gracefully when a key is absent.
  GEMINI_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  // Job-search sources (Track J) — all optional; the search skips a source
  // whose key is missing.
  ADZUNA_APP_ID: z.string().min(1).optional(),
  ADZUNA_APP_KEY: z.string().min(1).optional(),
  SERPAPI_KEY: z.string().min(1).optional(),
  // Which embedding backend the knowledge base uses. "auto" = Gemini when
  // GEMINI_API_KEY is set, else the local Transformers.js model.
  EMBEDDINGS_PROVIDER: z.enum(["auto", "gemini", "local"]).optional(),
  // GitHub personal access token for the repo connector (read-only scopes:
  // `repo` for private, or none for public). Optional — public repos work
  // unauthenticated at 60 req/hr.
  GITHUB_TOKEN: z.string().min(1).optional(),
  // Shared secret for Vercel Cron routes.
  CRON_SECRET: z.string().min(1).optional(),
  // The single owner's auth.users id — lets cron skip an auth-schema lookup.
  OWNER_USER_ID: z.uuid().optional(),
  // Public read-write demo account — a real, isolated auth.users row with its
  // own seeded dummy data (see scripts/seed-demo.ts). Optional: the "Try the
  // demo" login button and the daily reset cron both no-op without it.
  DEMO_EMAIL: z.email().optional(),
  DEMO_PASSWORD: z.string().min(8).optional(),
  DEMO_USER_ID: z.uuid().optional(),
  // Max paid LLM calls the demo account may make per rolling 24h (default 20).
  DEMO_LLM_CALLS_PER_DAY: z.coerce.number().int().min(0).optional(),
  // Cloudflare R2 (S3-compatible) — source of truth for the applications/ tree.
  // All optional so the app boots before R2 is configured; the R2 store throws
  // a clear error if used without them.
  R2_ACCOUNT_ID: z.string().min(1).optional(),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  R2_BUCKET: z.string().min(1).optional(),
  // Second R2 bucket — the source of truth for resume-domain files (master
  // résumé, profile, job-search config, media manifest). Same account.
  R2_FILES_BUCKET: z.string().min(1).optional(),
  // Cloudinary — visual proof (demo videos / screenshots / diagrams).
  // Format: cloudinary://<api_key>:<api_secret>@<cloud_name>
  CLOUDINARY_URL: z.string().min(1).optional(),
  // WhatsApp Cloud API (Business → WhatsApp). One system-user token for the platform's Meta business account,
  // the Meta app's secret (verifies every webhook call) and a verify token you choose (Meta echoes it once
  // when you register the webhook). All optional: without them the webhook refuses and nothing is sent.
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_APP_SECRET: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1).optional(),
  WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).optional(),
  // The platform's WhatsApp Business Account id (digits): needed to add shop numbers and manage message templates.
  WHATSAPP_WABA_ID: z.string().regex(/^\d{5,25}$/).optional(),
});

const optional = (v: string | undefined) => (v && v.length > 0 ? v : undefined);

const parsed = serverEnvSchema.safeParse({
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  DATABASE_URL: process.env.DATABASE_URL,
  APP_URL: resolveAppUrl(),
  ALLOWED_EMAILS: process.env.ALLOWED_EMAILS,
  GEMINI_API_KEY: optional(process.env.GEMINI_API_KEY),
  OPENAI_API_KEY: optional(process.env.OPENAI_API_KEY),
  ANTHROPIC_API_KEY: optional(process.env.ANTHROPIC_API_KEY),
  ADZUNA_APP_ID: optional(process.env.ADZUNA_APP_ID),
  ADZUNA_APP_KEY: optional(process.env.ADZUNA_APP_KEY),
  SERPAPI_KEY: optional(process.env.SERPAPI_KEY),
  EMBEDDINGS_PROVIDER: optional(process.env.EMBEDDINGS_PROVIDER),
  GITHUB_TOKEN: optional(process.env.GITHUB_TOKEN),
  CRON_SECRET: optional(process.env.CRON_SECRET),
  OWNER_USER_ID: optional(process.env.OWNER_USER_ID),
  DEMO_EMAIL: optional(process.env.DEMO_EMAIL),
  DEMO_PASSWORD: optional(process.env.DEMO_PASSWORD),
  DEMO_USER_ID: optional(process.env.DEMO_USER_ID),
  DEMO_LLM_CALLS_PER_DAY: optional(process.env.DEMO_LLM_CALLS_PER_DAY),
  R2_ACCOUNT_ID: optional(process.env.R2_ACCOUNT_ID),
  R2_ACCESS_KEY_ID: optional(process.env.R2_ACCESS_KEY_ID),
  R2_SECRET_ACCESS_KEY: optional(process.env.R2_SECRET_ACCESS_KEY),
  R2_BUCKET: optional(process.env.R2_BUCKET),
  R2_FILES_BUCKET: optional(process.env.R2_FILES_BUCKET),
  CLOUDINARY_URL: optional(process.env.CLOUDINARY_URL),
  WHATSAPP_ACCESS_TOKEN: optional(process.env.WHATSAPP_ACCESS_TOKEN),
  WHATSAPP_APP_SECRET: optional(process.env.WHATSAPP_APP_SECRET),
  WHATSAPP_VERIFY_TOKEN: optional(process.env.WHATSAPP_VERIFY_TOKEN),
  WHATSAPP_GRAPH_VERSION: optional(process.env.WHATSAPP_GRAPH_VERSION),
  WHATSAPP_WABA_ID: optional(process.env.WHATSAPP_WABA_ID),
});

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
    .join("\n");
  throw new Error(
    `Invalid or missing environment variables:\n${issues}\n\n` +
      `Copy .env.example to .env.local and fill in the values.`,
  );
}

export const env = parsed.data;

/** Normalized set of emails allowed to sign in. */
export const allowedEmails: ReadonlySet<string> = new Set(
  env.ALLOWED_EMAILS.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);

export function isAllowedEmail(email: string): boolean {
  const e = email.trim().toLowerCase();
  return allowedEmails.has(e) || (!!env.DEMO_EMAIL && e === env.DEMO_EMAIL.toLowerCase());
}

/** The platform admin: an email in ALLOWED_EMAILS (the demo account is not an admin). */
export function isAdminEmail(email: string | null | undefined): boolean {
  return !!email && allowedEmails.has(email.trim().toLowerCase());
}

export function isDemoEmail(email: string | null | undefined): boolean {
  return !!email && !!env.DEMO_EMAIL && email.trim().toLowerCase() === env.DEMO_EMAIL.toLowerCase();
}
