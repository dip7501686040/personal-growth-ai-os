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

## Deployment: one Worker (for now)

- **App Worker** — the Next.js app (`src/app`, control plane, domain, the tool-calling code the pages use). Deployed to Cloudflare Workers (Cloudflare lists Pages only for static exports).
- **Agent runtime** — currently lives in the same Worker: the Workflow and Durable Object classes are in `src/execution-plane/worker/` and are exported from `src/execution-plane/worker/app.ts` (the Worker's entry, with the cron schedule in `src/execution-plane/worker/cron.ts`). The app starts them through `ctx.exports`, so no binding is needed. It can be split into its own Worker later without changing the runtime code, because the app only talks to it through `src/execution-plane/graph/dispatch.ts`.

The Worker bundles what its entry imports, and the agent runtime must stay Workers-safe. It must never import `execution-plane/legacy` or any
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

## Organizations, roles and access (booking + order agents)

Agents sold to local organizations are multi-tenant. Tables: `organizations`, `organization_members`, `organization_invites`, `websites`
and the booking/order data (`organization_services`, `bookings`, `catalog_items`, `orders`, …), all keyed by `organization_id`.
Migrations `0028` (tables) and `0029` (double-booking exclusion constraint, RLS, realtime).

### Websites

Every sellable agent has one common website template (booking site, ordering site). Assigning the agent to an organization
(Business → Agents) creates a `websites` row as a **draft**; the admin customises it (template, colour, font, name, tagline,
about, contact) under Business → Websites and makes it **live**. Services, hours and the menu come from the organization's own
Setup. `draft` is visible only in the admin preview, `live` is public at `/o/<slug>[/<agent>]` and turns the customer chat on
(`prepareTurn` checks it), `paused` takes both offline. `/o/<slug>/<agent>/chat` (or `?embed=1`) is the chat alone, for the widget.
Owners see their websites read-only; only the admin customises.

### WhatsApp (M5)

Business → WhatsApp registers the automations provided to each organization (`automations`). An **agent** automation is live
WhatsApp: customers who message its business number talk to the organization's booking or order agent. A **task** automation is
only recorded (nothing runs it yet).

**Flow.** Meta posts every inbound message to `POST /api/whatsapp/webhook` (`src/app/api/whatsapp/webhook/route.ts`):

1. The call is refused unless `X-Hub-Signature-256` is a valid HMAC of the raw body with `WHATSAPP_APP_SECRET`.
2. `parseInbound` keeps customer messages; `handleInboundMessage` finds the automation by `metadata.phone_number_id`
   (status *Testing* or *Live*, agent assigned, organization active) and drops a message Meta delivered twice (`messages.external_id`).
3. The message becomes a normal agent turn (`submitCustomerMessage`, channel `whatsapp`): same quotas, per-customer cap and
   per-organization metering as the web chat, durable on a Workflow when available. The conversation is keyed by the customer's
   number (`conversations.external_id`, plus `channel_account` = the business number id).
4. When the turn finishes, `deliverPending` sends the agent's reply through the Graph API; the owner's later booking/order
   decision is sent the same way. Sends are retried (the nightly cleanup also retries); a refusal from Meta is stored in
   `messages.delivery_error`.

**What the agent understands.** Text, a tapped button or list choice, a shared location (as a sentence), a media caption, and
**voice notes and photos**: `src/lib/whatsapp/media.ts` downloads the file (Meta's media id → short-lived URL → bytes, with the
access token; capped at 3 MB), `domain/whatsapp/media-understanding.ts` asks Gemini to transcribe it (voice) or describe it (photo) in
one metered call (counts against the organization's daily AI allowance, `{type:"media", mimeType, data}` block, no tools), and the
result stands in for the message (`[Voice message] …`, `[Photo] … Caption: …`). Too large / unreadable / allowance used up → a
polite "please type" reply, no agent call. Reactions are never answered; videos and documents without a caption get the same
"please type" reply. The agent is told the customer's verified WhatsApp number and uses it for bookings and orders.

**The 24-hour window and templates.** Free-form text is allowed only within 24 hours of the customer's last message. The owner's
decisions (booking confirmed/declined, order accepted/ready/…) often come later, so each carries a **template**
(`messages.template` = `{key, params}`; definitions in `domain/whatsapp/templates.ts`, submitted from Business → WhatsApp →
Templates). `deliverPending` sends plain text inside the window; outside it sends the template if Meta has approved it
(`whatsapp_templates.status = approved`), else marks the message `delivery_error` (the owner can "Send again" from
Conversations once it is approved). The agent's own free-form replies are never templated (a reply is always inside the window).
Template status arrives on the webhook (`message_template_status_update`) or by "Check status". Language is English only for now.

**Rejected token.** A 401 / Meta code 190 keeps the reply for a retry (nightly cleanup, or "Send again"); other 4xx are final.

**Conversations.** Each organization has `/org/<slug>/conversations`: every chat (web and WhatsApp), the full thread, and for
WhatsApp whether each reply was sent, waiting or refused (with Meta's reason). Owners and the admin can resend.

**Adding a shop's number (platform-owned account).** Each shop gets its own number under the platform's WhatsApp Business Account
(`WHATSAPP_WABA_ID`), with the shop's name as display name. Business → WhatsApp → the automation → "Add the shop's own number"
(`domain/whatsapp/numbers.ts`): add the number (`POST /<waba>/phone_numbers`) → send the code (`request_code`) → verify
(`verify_code`) → register (`register`, random PIN used once and not stored; an existing PIN can be entered). The Phone number ID is
saved on the automation, the status moves to *Testing*, and Meta's display-name review (`phone_number_name_update` webhook, or
"Check the name review") is shown. A number set up by hand in Meta can still be used by pasting its Phone number ID.
Embedded Signup (each shop connecting its own WhatsApp account) is not built; it needs Meta Tech Provider approval first.

**Limits to know.** Meta's per-message pricing applies beyond its free allowance, billed to the platform's account (bill the shops
accordingly); a web chat is unaffected. Customers see the shop's name instead of the number only once Meta approves the display name.

**Setup (once).** In the Meta app: add the WhatsApp product, create a system-user access token (never expires), set the webhook to
`<APP_URL>/api/whatsapp/webhook` with the verify token, subscribe to `messages`, `message_template_status_update` and
`phone_number_name_update`, and subscribe the app to the account (`POST /<waba>/subscribed_apps`). Set the secrets
`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_WABA_ID` (optional `WHATSAPP_GRAPH_VERSION`,
default v23.0) in `.env` and on the Worker (`cf workers secrets update <NAME> --worker personal-growth-ai-os --text …`; the first
three plus `WHATSAPP_WABA_ID` are declared in `cloudflare.config.ts`, so set them before deploying). Workers Logs are on, and the
webhook logs one `[whatsapp]` line per message (outcome only, no numbers or text).

## Organization booking agent (milestone 2)

Agent graphs are LangGraph `StateGraph`s (`src/execution-plane/graph/runner.ts`): `decide ⇄ act → policy`, with each subagent a
separate graph the supervisor hands off to. State is a list of LangChain messages; the model is a LangChain chat model
(`ChatGoogle`) with the agent's tools bound, so tools are called natively (`tool_calls`) and a handoff is just another bound tool.
`src/lib/llm/chat-model.ts` keeps what we had around `runStructured`: the agent's model ladder, the daily free-tier headroom
check, `withFallbacks` to the next rung, and a callback handler that writes every call to `ai_usage` and the run log.
Replies are stored as LangChain "stored messages" (JSON) in Workflow steps, which keeps Gemini 3 thought signatures intact.

A customer opens `/o/<organization-slug>` and chats. No login: the browser gets a random httpOnly cookie
(`sc_<slug>`), and the hash of it keys one `conversations` row.

```
POST /api/org/<slug>/chat        (Origin must be this app)
  → handleCustomerMessage        src/execution-plane/graph/chat.ts
      limits: 600 chars, 60 messages per chat, 1.5 s gap, organization daily_run_cap, organization active + agent enabled
      → agent_runs row (organization_id, no user)  + agent_events (masked phone/email)
      → runAgentGraph              src/execution-plane/graph/runner.ts
          booking_agent (supervisor) ──handoff──▶ booking_scheduler (subagent, relay: direct)
          each step: the model returns tool calls or text; tools run in src/tool-calling/tools
          guardrails (src/execution-plane/guardrails): injection flag, per-tool call caps,
          policy_check (a reply can't claim a booking/cancel/move no tool did)
      → agent reply stored; run = completed | waiting_for_approval (pending booking) | failed
```

- The organization id, conversation id and idempotency key come from the server, never from model output
  (tool arguments are `.strict()` zod schemas, so a `organization_id` argument is rejected).
- In "owner confirms" mode a booking is `pending` + an `approvals` row; the owner approves on the
  agent's Data tab, which also posts a message into the customer's chat and finishes the run.
- Owners edit services, hours, days off and settings at `/org/<slug>/settings` (staff can only act on bookings).
- Tests script the model (`test/organization-chat.test.ts`) and run the real runner, tools and DB.

Known limits: one customer turn costs ~4–5 model calls;
there is no per-IP rate limit yet (only per chat and per organization); approval is DB state until the
Workflows milestone replaces it with `waitForEvent`.

## Organization order agent (milestone 3)

Same runtime as the booking agent (`handleCustomerMessage` with `agentId: "order_agent"`), different tools
(`src/tool-calling/tools/orders.ts`) and domain (`src/domain/orders/`).

- `order_agent` (supervisor: organization info, catalogue) hands off to `order_taker` (list_catalog, price_order,
  place_order, lookup_order, cancel_order).
- Prices and totals are always read from `catalog_items` in the database; the model only picks item ids and
  quantities (1–50, at most 15 lines). Another organization's item id is "unknown". `minimum_order_amount`,
  `accepts_delivery` and the YAML `max_amount` are enforced in the domain code, not in the prompt.
- `place_order` creates a `pending` order + an `accept_order` approval (idempotent per conversation+arguments).
  The owner accepts/declines/marks ready/done on the agent's Data tab; each step that matters posts a message
  into the customer's chat, and accepting or declining finishes the waiting run.
- Customers can cancel only while the order is pending (reference + phone); after acceptance they must contact the organization.
- Delivery address is stored in the order's notes (no separate column yet).
- An organization with both agents shows a chooser at `/o/<slug>`; each agent has its own conversation per browser
  (`/o/<slug>/booking`, `/o/<slug>/orders`).
- The policy guardrail also blocks "I've placed your order" without `place_order`, and "confirmed/accepted" before
  the organization has actually accepted.

## Durable turns, approval waits and the embeddable chat (milestone 4)

On Cloudflare each customer message runs as one **Workflow instance** (`AgentTurnWorkflow`, `src/execution-plane/worker/agent-workflow.ts`,
instance id = agent run id). Anywhere else (Node, tests, `next dev`) the same code runs inline in the request.

```
POST /api/org/<slug>/chat → submitCustomerMessage
   prepareTurn   limits, customer message saved, agent_runs row (status running)          (request)
   dispatcher.start → Workflow instance                                                    (returns 202 "processing")
        executeTurn   load → [llm-N, tool-N, log-N …] → finalize          every call is a step.do
        awaitOwnerDecision   if a booking/order is pending: step.waitForEvent("owner-decision",
                             timeout = hitl.timeout of the agent that asks for approval)
              owner acts in the app → decideBooking/decideOrder → notifyOwnerDecision → sendEvent
              timeout → hitl.on_timeout: reject = booking/order rejected, customer told, run closed
the page then watches GET /api/org/<slug>/chat/stream (SSE) and reads GET /api/org/<slug>/chat when a hint arrives;
without a stream it polls that endpoint every 1.5 s until the agent's reply is the last message
```

- **Why steps:** a step is stored, retried and replayed instead of re-run, so a restart never calls the model or books
  twice; and each step has its own CPU budget (10 ms on the free plan), which a whole multi-call turn would not fit in
  one request. The agent graph (`runner.ts`, a LangGraph `StateGraph`) takes a `step` function; the graph around the steps is deterministic,
  so a replay re-runs it and every step answers from storage.
- **One turn at a time per chat:** a second message while the first is still running is answered with "one moment".
- **Seam:** `src/execution-plane/graph/dispatch.ts` (`setTurnDispatcher`). `src/execution-plane/worker/app.ts` registers the Workflow-backed
  dispatcher on `globalThis`; without one, `submitCustomerMessage` just runs the turn inline.
- **Limits to know (free plan):** 100 concurrent Workflow instances per account — a turn waiting on an owner holds one
  until the owner acts or `hitl.timeout` (booking 12 h, order 2 h) passes — and 1,024 steps per instance (a turn uses ~10–25).
- `on_timeout: escalate` only logs for now: there is no channel to escalate to until WhatsApp (M5).

### Embedding on an organization's own site

```html
<script src="https://YOUR-APP/widget.js" data-organization="raju-salon" async></script>
<!-- data-agent="booking" | "orders" when the organization has both; data-label, data-color optional -->
```

`public/widget.js` adds a floating button that opens `/o/<slug>` in an iframe. `/o/*` is the only path that may be framed
by other sites (`next.config.ts`); everything else keeps `frame-ancestors 'self'`. Third-party cookies are blocked inside an
iframe on another site, so the widget keeps the chat token in its own localStorage and sends it as `x-chat-token`.

### Live updates (SSE)

A Workflow can't answer the request that started it, so progress reaches the browser through a **Durable Object per
conversation** (`ChatChannel`, `src/execution-plane/worker/chat-channel.ts`, logic in `src/execution-plane/graph/sse-hub.ts`):

- `GET /api/org/<slug>/chat/stream` forwards to the conversation's object and returns its `text/event-stream`.
- The Workflow publishes `status` ("Checking availability…") before each tool, then `sync` + `done` when the reply is stored;
  owner decisions publish `sync` (the owner's message is in the chat).
- Events are only hints. Message text never travels over the stream; the page reads `GET /chat?after=…` on a hint. So a
  dropped stream, a missed event or an evicted object never loses a message — the page polls as before.
- The stream is read with `fetch` (not `EventSource`) so the embed widget can send its `x-chat-token` header. Streams end at
  `done`, after 2 minutes, or when the client leaves; a 15 s heartbeat keeps proxies from closing idle ones.
- Only the *finished* reply is sent, not token-by-token: the agent's tool calls come first and its final text is the reply.

## Usage, free-tier allowances and rate limits

**Two kinds of limit, on purpose.** Rate limits stop bursts and abuse and are approximate; allowances are exact daily budgets kept in the database.

- **Rate limits** (`src/lib/ratelimit`). One table of rules (`rules.ts`) covers every public or open route: chat send/read/stream,
  the `/o/<slug>` page, `/api/public/*`, `/api/media-files/*`, and sign-in/reset. Each rule is a Cloudflare Workers Rate Limiting binding
  (`RL_<RULE>`, declared in `cloudflare.config.ts` from the same table). The Worker entry checks them before any page, database or model
  work and answers `429` with `Retry-After`. Bindings count per Cloudflare location and the period is 10 or 60 s, so they are burst
  control only. Without a binding (local, tests, `CF_RATELIMIT=off`) a per-isolate in-memory counter is used. A limiter that errors lets
  the request through. Blocked requests for an organization are tallied (max one DB write per organization per 10 s) for its Usage page.
- **Allowances** (`src/domain/usage`). `organization_usage_daily` counts, per organization and *quota day*, messages, runs, `ai_calls`, tokens, streams,
  blocked/refused requests, failed runs and fallback-model calls. The quota day is the America/Los_Angeles day, when Gemini's free tier
  resets (`src/lib/llm/quota-day.ts`). `organization_limits` holds each organization's allowance (default 100 AI calls and 150 turns a day; the admin edits
  it on the organization's admin page). `checkNewTurn` runs in `prepareTurn`, before anything is stored or a Workflow starts, and refuses when the
  organization's allowance is spent or when the platform's pool for the agents' model is 90% used (the last 10% is kept for the cron jobs and the
  owner). A turn already running may finish up to 12 calls past the allowance, not further. There is no paid fallback model, so a refusal
  never costs money; the customer is told to contact the organization.
- **Ledger.** Every model call goes through `LedgerHandler` (`src/lib/llm/chat-model.ts`), which writes `ai_usage` (now with `organization_id`),
  the run log and the organization's counters.
- **Owner view.** `/org/<slug>/usage`: today's AI calls and messages against the allowance, a 7-day chart, 30-day totals, health counters
  and per-agent runs. Owners never see platform-wide numbers, only whether chats are currently closed. The admin sees the shared pool on
  `/business/organizations` and the allowance editor on each organization.
- **Not metered:** Workflow steps and Durable Object time can't be attributed to an organization from inside the app; the Cloudflare dashboard has
  the account totals.

More on what protects each free-tier limit, and the one thing the app cannot protect (the 100,000 Worker requests a day): see
[abuse-protection.md](abuse-protection.md).
