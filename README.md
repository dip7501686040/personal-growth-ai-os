# Personal Growth AI OS

A single-user personal AI operating system. Six specialized agents — Learning,
Project / Proof-of-Work, Career, Content, Business, and Chief of Staff — share
one evolving **Proof-of-Skills graph** so the whole thing behaves as one
connected intelligence, not six chatbots.

See [`docs/system-design.md`](docs/system-design.md) and
[`docs/mvp-scope.md`](docs/mvp-scope.md).

## Stack

- Next.js 16 (App Router) · React 19 · TypeScript strict
- Tailwind CSS v4 · shadcn/ui
- Supabase (Postgres, Auth, Realtime, Storage)
- Drizzle ORM
- Zod
- Gemini + OpenAI behind an `LLMProvider` abstraction (Phase 3+)
- Cloudflare Workers (vinext) + Cron Triggers — see `src/execution-plane/worker/` and `cloudflare.config.ts`

## Local setup

Requires Node 24 (`nvm use` picks it up if you have nvm) and pnpm.

```bash
pnpm install
cp .env.example .env.local   # then fill in the values
pnpm dev                     # http://localhost:3000
```

### Environment

Fill `.env.local` from `.env.example`:

| Variable | Where to get it |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → API |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | same |
| `SUPABASE_SECRET_KEY` | same (server only) |
| `DATABASE_URL` | Supabase → Database → Connection string → Session pooler (port 5432) — not the transaction pooler |
| `DIRECT_URL` | Session pooler / direct (port 5432), used for migrations — optional |
| `APP_URL` | `http://localhost:3000` locally; the deployed URL in production |

Later phases add `GEMINI_API_KEY`, `OPENAI_API_KEY`, `CRON_SECRET`, `INGEST_TOKEN`.

### Supabase Auth config

In the Supabase dashboard → Authentication → URL Configuration:

- **Site URL**: `http://localhost:3000` (and your production URL, the same value as `APP_URL`)
- **Redirect URLs**: add `http://localhost:3000/auth/callback`,
  `http://localhost:3000/auth/confirm`, and the same two on your production domain.

The default magic-link email template works as-is (it redirects to
`/auth/callback` with a `code`). `/auth/confirm` is also provided for the
`token_hash` template variant.

## Database

```bash
pnpm db:generate   # create a migration from src/lib/db/schema
pnpm db:migrate    # apply migrations
pnpm db:studio     # browse data
```

Phase 1 introduces no application tables — Supabase manages `auth.users`.

## Résumé + applications data (not in git)

`resume/` and `applications/` are gitignored — Cloudflare R2 is the source of
truth, not the repo (two buckets, `my-files` and `applications`; see
`R2_*` / `R2_FILES_BUCKET` in `.env.local`). Every loader falls back to a
local copy under `resume/`/`applications/` when R2 isn't reachable.

| local path | R2 key | role |
|---|---|---|
| `resume/master.json` | `resume/master.json` | **Machine source of truth** for the résumé. Every tailored résumé is built from this — edit it, not `master.md`. |
| `resume/master.md` | `resume/master.md` | Read-only rendered view. Regenerate: `pnpm resume backend --out /tmp/r && cp /tmp/r/resume.md resume/master.md` |
| `resume/profile.json` | `resume/profile.json` | Standing answers for application forms/outreach (`src/lib/apply/profile.ts`). Copy from `profile.example.json`. |
| `resume/job-search.json` | `resume/job-search.json` | Morning job-search config (`titles`, `skills`, `targetCountries`, filters). |
| `resume/media-manifest.json` | `resume/media-manifest.json` | Visual-proof index (`pnpm media upload`). |
| `resume/Dipankar_Saha_Resume.pdf` | `resume/Dipankar_Saha_Resume.pdf` | The **default résumé** — generated from `master.json` (backend archetype). Per-archetype copies: `resume/{backend,ai-llm,platform}/Dipankar_Saha_Resume.pdf`. The previous hand-authored PDF is kept in `resume/archive/`. |
| `resume/out/<archetype>/resume.{md,html,pdf}` | same | Generator output. Experience comes right after Skills; personal projects nest under the Veztraa entry with an "independent, not company-owned" label; standalone projects follow. Every tailored résumé (`/apply-*`, `pnpm resume --jd`) uses this same layout, and the PDF font/spacing auto-fits the largest size that keeps 2 pages. |
| `applications/<date>/<folder>/…` | `<date>/<folder>/…` | Per-job application bundles — see `src/domain/applications/generate.ts`. |

Sync commands:
```bash
pnpm files push|pull|list [file]     # local resume/  <-> R2 my-files
pnpm apply  push|pull [target]       # local applications/ <-> R2 applications
```

## Scripts

| Script | Purpose |
|---|---|
| `pnpm dev` | Dev server (Turbopack) |
| `pnpm build` / `pnpm start` | Production build / serve |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm db:*` | Drizzle Kit |

## Project layout

```
src/
  app/            routes, server actions, route handlers, auth callbacks
  proxy.ts        Next 16 proxy: Supabase session refresh + route guard
  control-plane/  agent setup before a run: YAML agent definitions, validation, run creation
  execution-plane/ everything that runs an agent: LangGraph graphs, DBOS durable worker, guardrails, HITL
  tool-calling/   what agents call: tools, skills, connectors (github, gmail, r2, media), context
  domain/         the app's own domain services used by the pages (skills, projects, knowledge, ...)
  lib/
    db/           Drizzle client + schema barrel
    supabase/     server / client / middleware helpers
    env.ts        Zod-validated server environment
    nav.ts        sidebar nav config
  components/      UI (shadcn/ui + app components)
collector/        standalone Mac activity collector (Phase 2.5)
docs/             system design + MVP scope
drizzle/          generated SQL migrations
```
