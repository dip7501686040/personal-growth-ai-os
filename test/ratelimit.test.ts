import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { RULES, bindingName, rulesFor } from "../src/lib/ratelimit/rules";
import { rateLimited, resetMemoryLimiter, type EdgeLimiter } from "../src/lib/ratelimit/guard";

beforeEach(() => resetMemoryLimiter());

const req = (path: string, init: RequestInit & { ip?: string } = {}) =>
  new Request(`https://app.test${path}`, { ...init, headers: { "cf-connecting-ip": init.ip ?? "1.2.3.4", ...(init.headers as Record<string, string>) } });

test("every public or open route maps to a rule; authenticated app routes and cron do not", () => {
  const rules = (m: string, p: string) => rulesFor(m, p).map((r) => r.rule);
  assert.deepEqual(rules("POST", "/api/org/acme/chat"), ["chat_post"]);
  assert.deepEqual(rules("GET", "/api/org/acme/chat"), ["chat_poll", "chat_read_ip"]);
  assert.deepEqual(rules("GET", "/api/org/acme/chat/stream"), ["chat_stream", "chat_read_ip"]);
  assert.deepEqual(rules("POST", "/api/whatsapp/webhook"), ["whatsapp_webhook"]);
  assert.deepEqual(rules("GET", "/api/whatsapp/webhook"), ["whatsapp_webhook"]);
  assert.deepEqual(rules("GET", "/o/acme"), ["public_page"]);
  assert.deepEqual(rules("GET", "/o/acme/anything"), ["public_page"]);
  for (const p of ["projects", "features", "content", "content-cards", "media"]) assert.deepEqual(rules("GET", `/api/public/${p}`), ["public_api"]);
  assert.deepEqual(rules("GET", "/api/media-files/a/b.pdf"), ["media_files"]);
  assert.deepEqual(rules("POST", "/login"), ["auth"]);
  assert.deepEqual(rules("POST", "/reset-password"), ["auth"]);
  assert.deepEqual(rules("GET", "/auth/confirm"), ["auth"]);
  assert.deepEqual(rules("GET", "/api/cron/daily-learning"), []);
  assert.deepEqual(rules("GET", "/org/acme/usage"), []);
  assert.equal(rulesFor("POST", "/api/org/acme/chat")[0].slug, "acme");
});

test("every rule has a valid period, and its binding name is stable", () => {
  for (const [name, r] of Object.entries(RULES)) {
    assert.ok([10, 60].includes(r.period), name);
    assert.ok(r.limit > 0, name);
  }
  assert.equal(bindingName("chat_post"), "RL_CHAT_POST");
});

test("without bindings the in-memory counter blocks the 11th chat message in a minute, per caller", async () => {
  const t = 1_000_000;
  for (let i = 0; i < RULES.chat_post.limit; i++) assert.equal(await rateLimited(req("/api/org/acme/chat", { method: "POST" }), { now: t + i }), null);
  const blocked = await rateLimited(req("/api/org/acme/chat", { method: "POST" }), { now: t + 50 });
  assert.equal(blocked?.status, 429);
  assert.equal(blocked?.headers.get("retry-after"), "60");
  assert.equal(((await blocked!.json()) as { error: string }).error, "rate_limited");
  // another caller is unaffected, and the window ends
  assert.equal(await rateLimited(req("/api/org/acme/chat", { method: "POST", ip: "9.9.9.9" }), { now: t + 50 }), null);
  assert.equal(await rateLimited(req("/api/org/acme/chat", { method: "POST" }), { now: t + 61_000 }), null);
});

test("a binding decides when there is one, keyed by the caller; pages get plain text", async () => {
  const seen: string[] = [];
  const deny: EdgeLimiter = { limit: async ({ key }) => (seen.push(key), { success: false }) };
  const allow: EdgeLimiter = { limit: async () => ({ success: true }) };
  const res = await rateLimited(req("/o/acme"), { env: { RL_PUBLIC_PAGE: deny } });
  assert.equal(res?.status, 429);
  assert.match(res!.headers.get("content-type")!, /text\/plain/);
  assert.deepEqual(seen, ["ip:1.2.3.4"]);
  assert.equal(await rateLimited(req("/o/acme"), { env: { RL_PUBLIC_PAGE: allow } }), null);
});

test("chat reads are keyed by the chat token, so people behind one address don't share a limit", async () => {
  const keys: string[] = [];
  const spy: EdgeLimiter = { limit: async ({ key }) => (keys.push(key), { success: true }) };
  const token = "a".repeat(40);
  await rateLimited(req("/api/org/acme/chat", { headers: { "x-chat-token": token } }), { env: { RL_CHAT_POLL: spy } });
  await rateLimited(req("/api/org/acme/chat", { headers: { cookie: `x=1; sc_acme=${"b".repeat(40)}` } }), { env: { RL_CHAT_POLL: spy } });
  await rateLimited(req("/api/org/acme/chat", { headers: { "x-chat-token": "short" } }), { env: { RL_CHAT_POLL: spy } });
  assert.deepEqual(keys, [`t:${token}`, `t:${"b".repeat(40)}`, "ip:1.2.3.4"]);
});

test("a blocked request is reported for its organization; a failing limiter lets requests through", async () => {
  const blockedFor: string[] = [];
  const deny: EdgeLimiter = { limit: async () => ({ success: false }) };
  await rateLimited(req("/api/org/acme/chat", { method: "POST" }), { env: { RL_CHAT_POST: deny }, onBlocked: (s) => blockedFor.push(s) });
  assert.deepEqual(blockedFor, ["acme"]);
  const broken: EdgeLimiter = { limit: async () => { throw new Error("binding down"); } };
  assert.equal(await rateLimited(req("/api/org/acme/chat", { method: "POST" }), { env: { RL_CHAT_POST: broken } }), null);
  assert.equal(await rateLimited(req("/org/acme"), { env: {} }), null);
});

test("an oversized body is refused before it is read; normal sizes and other methods pass", async () => {
  const big = req("/api/org/acme/chat", { method: "POST", headers: { "content-length": "9000" } });
  const res = await rateLimited(big);
  assert.equal(res?.status, 413);
  assert.equal(await rateLimited(req("/api/org/acme/chat", { method: "POST", headers: { "content-length": "300" } }), { now: 1 }), null);
  assert.equal((await rateLimited(req("/login", { method: "POST", headers: { "content-length": "99999" } })))?.status, 413);
  assert.equal(await rateLimited(req("/api/org/acme/chat", { headers: { "content-length": "99999" } })), null);
});
