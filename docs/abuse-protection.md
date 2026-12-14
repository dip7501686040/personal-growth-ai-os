# Staying inside the free tiers under abuse

Anyone on the internet can open an organization's chat link, so every free-tier limit is something a stranger could try to use up. On the free
plans, going over a limit means **things stop working until the limit resets — not a bill**. This page lists each limit, who can reach
it, and what holds it. (Code: `src/lib/ratelimit`, `src/domain/usage`.)

## The limits and what protects each

| Free-tier limit | How an abuser reaches it | What stops or contains it |
|---|---|---|
| Gemini free quota (500 calls/day) | Many chats, or one script | Per-organization daily allowance; per-visitor cap (25 turns/organization/day); platform pool stops new chats at 90%; 600-char messages, 60 per chat, ≤`max_llm_calls` per turn |
| Workflow instances (100 at once, account-wide) | Many bookings left waiting for the owner | Max 3 waiting requests per chat, 25 per organization; new chats stop at 80 instances in use |
| Database (500 MB) | Flooding chats, bookings, logs | Allowances cap what can be written per day; nightly `cleanup` job deletes idle chats (30 d), run logs (30 d), old runs (90 d), counters |
| Durable Object time (13,000 GB-s/day) | Holding live streams open | A stream opens only while a turn is running; ≤3 per chat, 2 min max; chat falls back to polling if the object is out |
| Worker CPU (10 ms/request) | Huge request bodies | Bodies over 8 KB (chat) / 32 KB (login) are refused before they are read |
| Magic-link emails (Supabase default SMTP) | Requesting links for a known address | Only allow-listed or invited addresses get a link; 10 sign-in requests/min/IP. Password sign-in still works. **Set up custom SMTP** to lift the 2/hour email limit. |
| Demo account's model use | Anyone can click "Try the demo" | Global cap of 20 paid calls a day (`DEMO_LLM_CALLS_PER_DAY`) |
| R2 (10 GB, 1M writes, 10M reads/month; the only service that bills past its free tier) | Downloads | Files are behind login; downloads rate-limited; ~2 MB stored |
| Static files and scanner paths | Random URLs | Not part of the app's routes, so assets answer them: free and not counted |

## The Free plan's 100,000 Worker requests a day

A request the Worker rejects with a 429 is still a Worker request, so no code inside the Worker can stop a determined flood from using up
the day's allowance (the site then errors until 00:00 UTC; nothing is billed). What the app does to keep that from being easy or accidental:

- **Only the app's own routes start the Worker.** `cloudflare.config.ts` builds `run_worker_first` from the folders in `src/app`
  (`src/execution-plane/worker/worker-first.ts`). Every other URL — `/wp-login.php`, `/.env`, `/admin`, and the rest of what scanners
  try on any public address — is answered by static assets, which are free and not counted. `test/worker-first.test.ts` fails if a
  route in the app would stop starting the Worker.
- **Static files** (`/widget.js`, `/_next/static/*`, `*.svg`) never start the Worker either.
- **Open pages don't poll forever.** The customer chat checks for the owner's reply every 6 s at first, backs off to every 2 minutes,
  and stops after 10 minutes without a tap or keypress (it resumes on activity). Before, a tab left open cost about 14,000 requests a
  day, so seven forgotten tabs could use the whole allowance.
- **A turn is about 10–15 requests**, so real traffic is far below the cap: the Gemini free quota allows about 80 booking chats a day.

What it can't do: block a flood of requests to the real routes (`/o/<slug>`, `/api/org/<slug>/chat`). Cloudflare only lets you block
those before the Worker on a domain in your account (a `*.workers.dev` address has no firewall settings). When you add one, in that zone,
all free:

1. **Security → WAF → Rate limiting rules** (Free plan: 1 rule): all incoming requests, same IP, **60 requests per 1 minute**, action
   **Block**. Blocked requests never reach the Worker, so they don't count.
2. **Security → Bots → Bot Fight Mode**: on. **Security level**: Medium (switch to *I'm Under Attack* during an attack).
3. Add the domain as a Custom Domain on the Worker, set `APP_URL` to it, and turn the `workers.dev` address off.

**If you are being flooded before then:** Workers & Pages → the Worker → Settings → Domains & Routes → disable the `workers.dev` route.
Requests stop starting the Worker straight away (the site is off until you enable it again), and nothing more counts. Also set
**Notifications** (dashboard → Notifications) for Workers usage so you hear about it first.

## What an admin can see

`/business/organizations` shows the shared Gemini pool, Workflow instances in use, and the database size against 500 MB. Each organization's page shows
its own usage and the allowance editor.
