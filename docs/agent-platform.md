# Agent platform (control plane / execution plane / tool calling)

```
src/
  control-plane/     agent setup, before a run
    agents/          one YAML file per agent (supervisor + each subagent)
  execution-plane/   running agents
    legacy/          original BaseAgent agents (learning, career, content, ...) — unchanged
    approvals/       approval queue service (HITL decisions)
  tool-calling/      what agents call
    connectors/      github, gmail (outreach), r2, media — external systems
    context/         personal-context engine
  domain/            the app's own domain services (skills, projects, knowledge, ...)
  app/               routes, API handlers, UI — unchanged
```

Planned, not built yet: `control-plane/{loader,schema,registry}`,
`execution-plane/{graphs,worker,guardrails,hitl}`, `tool-calling/{tools,skills}`.

## Run flow (Cloudflare Workflows)

1. `POST /api/...` (in `src/app/api`) validates the request and asks the control plane for the agent definition.
2. A run row is created (`agent_runs`, status `queued`); its `run_id` is returned immediately.
3. The app starts a Workflow instance with `env.AGENT_RUN.create({ id: run_id, params })`. Using `run_id` as the instance id keeps starts idempotent. There is no separate queue.
4. The Workflow (in the agent Worker) runs the LangGraph graphs: the supervisor graph, with each subagent as its own graph. Every LLM call, tool call, connector call and guardrail check is its own `step.do`, so a crash resumes from the last finished step.
5. Guardrails run exactly as declared in the agent's YAML (input, per-tool-call, output).
6. Irreversible tools pause on `step.waitForEvent("approval-<id>")`. The approve/reject action calls `instance.sendEvent(...)`. A timeout throws, so the YAML `on_timeout` is handled in a try/catch.
7. Every step writes `agent_events`, so the existing run console can follow along.

## Deployment: two Workers

- **App Worker** — the Next.js app (`src/app`, control plane, domain, the tool-calling code the pages use). Deployed to Cloudflare Workers (Cloudflare lists Pages only for static exports).
- **Agent Worker** — exports the Workflow class. Entry lives in `src/execution-plane/worker/`, with its own wrangler config. The app binds to it (`workflows` binding with `script_name`).

The Agent Worker bundles only what its entry imports. It must never import `execution-plane/legacy` or any
module that uses `node:fs`, `child_process`, headless Chrome or local embeddings — those cannot run on Workers.

## Dependency direction

`app` → `control-plane`, `execution-plane` → `tool-calling` → `domain` / `lib`.
`control-plane` never imports `execution-plane`. `tool-calling` never imports `execution-plane`.
Anything the Agent Worker imports must be Workers-compatible.

## Open decisions

- LangGraph JS inside Workflows: drive the graph so each node call is a `step.do` (durable), rather than letting LangGraph's executor run many nodes inside one step. Needs a spike.
- Database access from Workers: Hyperdrive + `postgres`/Drizzle (`nodejs_compat`), or the Supabase HTTP API.
- Business agents' run and workflow pages hang off the Business menu (`src/lib/nav.ts`).
- `src/lib/llm` stays shared for now; it may move into the execution plane.

## Shops, roles and access (booking + order agents)

Agents sold to local shops are multi-tenant. Tables: `shops`, `shop_members`, `shop_invites`, `shop_agents`
and the booking/order data (`shop_services`, `bookings`, `catalog_items`, `orders`, …), all keyed by `shop_id`.
Migrations `0028` (tables) and `0029` (double-booking exclusion constraint, RLS, realtime).

| Role | Who | Sees |
|---|---|---|
| `admin` | email in `ALLOWED_EMAILS` | the whole personal app, **Business · Shops & agents**, and any shop at `/shop/<slug>` |
| `demo` | `DEMO_EMAIL` | the personal app with sample data. Never shops. |
| `shop` | row in `shop_members` | only `/shop/<their-slug>/…`: Overview + each agent assigned in `shop_agents`, each with Run log / Workflow / Data |
| `none` | signed in, nothing else | `/no-access` |

- Roles are resolved in `src/lib/access.ts` (`getAccess`, cached per request).
- `requireUser()` / `requireUserId()` are **personal-app only**: shop owners are redirected, so the personal app's
  server actions and API routes can't be driven by a shop owner even if they obtain an action id.
- Shop pages use `requireShopAccess(slug)` (404 for anyone who isn't the admin or a member). Shop data queries
  (`src/domain/shops/service.ts`) always take `shopId` from that result, never from a request.
- Admin actions (`business/shops/actions.ts`) each call `requireAdmin()` themselves.
- **Inviting an owner**: the admin adds their email (`shop_invites`). The owner requests a magic link on `/login`
  (an invited email may create its account), and the invite becomes a `shop_members` row on first sign-in. Supabase's
  own invite email isn't used — its link carries tokens in the URL fragment, which the server can't read.
- The agent definitions that can be sold are the `audience: shop` supervisors in `src/control-plane/agents/`.
