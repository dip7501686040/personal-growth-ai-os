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

## Shop booking agent (milestone 2)

A customer opens `/s/<shop-slug>` and chats. No login: the browser gets a random httpOnly cookie
(`sc_<slug>`), and the hash of it keys one `conversations` row.

```
POST /api/shop/<slug>/chat        (Origin must be this app)
  → handleCustomerMessage        src/execution-plane/graph/chat.ts
      limits: 600 chars, 60 messages per chat, 1.5 s gap, shop daily_run_cap, shop active + agent enabled
      → agent_runs row (shop_id, no user)  + agent_events (masked phone/email)
      → runAgentGraph              src/execution-plane/graph/runner.ts
          booking_agent (supervisor) ──handoff──▶ booking_scheduler (subagent, relay: direct)
          each step: model returns one JSON action {tool | reply}; tools run in src/tool-calling/tools
          guardrails (src/execution-plane/guardrails): injection flag, per-tool call caps,
          policy_check (a reply can't claim a booking/cancel/move no tool did)
      → agent reply stored; run = completed | waiting_for_approval (pending booking) | failed
```

- The shop id, conversation id and idempotency key come from the server, never from model output
  (tool arguments are `.strict()` zod schemas, so a `shop_id` argument is rejected).
- In "owner confirms" mode a booking is `pending` + an `approvals` row; the owner approves on the
  agent's Data tab, which also posts a message into the customer's chat and finishes the run.
- Owners edit services, hours, days off and settings at `/shop/<slug>/settings` (staff can only act on bookings).
- Tests script the model (`test/shop-chat.test.ts`) and run the real runner, tools and DB.

Known limits: the runner is our own loop (not LangGraph); one customer turn costs ~4–5 model calls;
there is no per-IP rate limit yet (only per chat and per shop); approval is DB state until the
Workflows milestone replaces it with `waitForEvent`.

## Shop order agent (milestone 3)

Same runtime as the booking agent (`handleCustomerMessage` with `agentId: "order_agent"`), different tools
(`src/tool-calling/tools/orders.ts`) and domain (`src/domain/orders/`).

- `order_agent` (supervisor: shop info, catalogue) hands off to `order_taker` (list_catalog, price_order,
  place_order, lookup_order, cancel_order).
- Prices and totals are always read from `catalog_items` in the database; the model only picks item ids and
  quantities (1–50, at most 15 lines). Another shop's item id is "unknown". `minimum_order_amount`,
  `accepts_delivery` and the YAML `max_amount` are enforced in the domain code, not in the prompt.
- `place_order` creates a `pending` order + an `accept_order` approval (idempotent per conversation+arguments).
  The owner accepts/declines/marks ready/done on the agent's Data tab; each step that matters posts a message
  into the customer's chat, and accepting or declining finishes the waiting run.
- Customers can cancel only while the order is pending (reference + phone); after acceptance they must contact the shop.
- Delivery address is stored in the order's notes (no separate column yet).
- A shop with both agents shows a chooser at `/s/<slug>`; each agent has its own conversation per browser
  (`/s/<slug>/booking`, `/s/<slug>/orders`).
- The policy guardrail also blocks "I've placed your order" without `place_order`, and "confirmed/accepted" before
  the shop has actually accepted.
