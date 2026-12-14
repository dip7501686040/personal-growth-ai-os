import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";
import { reply, scripted } from "./helpers/script";

// Per-organization metering and quotas: counters, allowances, the platform pool, and the quota-day boundary.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const day = await import("../src/lib/llm/quota-day");
  const meter = await import("../src/domain/usage/meter");
  const limits = await import("../src/domain/usage/limits");
  const quota = await import("../src/domain/usage/quota");
  const report = await import("../src/domain/usage/report");
  const blocked = await import("../src/domain/usage/blocked");
  const chat = await import("../src/execution-plane/graph/chat");
  const organizationsSvc = await import("../src/domain/organizations/service");
  const manage = await import("../src/domain/booking/manage");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, day, meter, limits, quota, report, blocked, chat, organizationsSvc, manage, eq: drizzle.eq };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const NOW = new Date("2030-06-09T20:00:00Z"); // 13:00 Pacific
async function makeOrganization(name: string) {
  const organization = await c.organizationsSvc.createOrganization({ name });
  await c.organizationsSvc.setOrganizationAgent(organization.id, "booking_agent", true);
  const fresh = (await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, organization.id)))[0];
  return fresh;
}

test("the quota day is the Pacific day, and resets at Pacific midnight", () => {
  assert.equal(c.day.quotaDay(new Date("2030-06-09T06:59:00Z")), "2030-06-08"); // 23:59 PDT
  assert.equal(c.day.quotaDay(new Date("2030-06-09T07:00:00Z")), "2030-06-09"); // 00:00 PDT
  assert.equal(c.day.quotaDay(new Date("2030-12-09T07:59:00Z")), "2030-12-08"); // winter: PST is UTC-8
  assert.equal(c.day.quotaDayStart(NOW).toISOString(), "2030-06-09T07:00:00.000Z");
  assert.equal(c.day.quotaResetAt(NOW).toISOString(), "2030-06-10T07:00:00.000Z");
});

test("counters add up per organization and day, and history fills the empty days", async () => {
  const a = await makeOrganization("Meter A");
  const b = await makeOrganization("Meter B");
  await c.meter.bump(a.id, { ai_calls: 2, messages: 1 }, NOW);
  await c.meter.bump(a.id, { ai_calls: 3, input_tokens: 500, failed_runs: 0 }, NOW);
  await c.meter.bump(b.id, { ai_calls: 7 }, NOW);
  await c.meter.bump(a.id, { ai_calls: 4 }, new Date("2030-06-07T20:00:00Z"));
  const today = await c.meter.usageToday(a.id, NOW);
  assert.deepEqual([today.ai_calls, today.messages, today.input_tokens, today.failed_runs], [5, 1, 500, 0]);
  assert.equal((await c.meter.usageToday(b.id, NOW)).ai_calls, 7);

  const hist = await c.meter.usageHistory(a.id, 5, NOW);
  assert.deepEqual(hist.map((h) => h.day), ["2030-06-05", "2030-06-06", "2030-06-07", "2030-06-08", "2030-06-09"]);
  assert.deepEqual(hist.map((h) => h.counts.ai_calls), [0, 0, 4, 0, 5]);

  const map = await c.meter.usageTodayForOrganizations([a.id, b.id], "ai_calls", NOW);
  assert.equal(map.get(a.id), 5);
  assert.equal(map.get(b.id), 7);
});

test("an organization's allowance stops new turns, and one organization doesn't spend another's", async () => {
  const a = await makeOrganization("Quota A");
  const b = await makeOrganization("Quota B");
  assert.deepEqual(await c.limits.getOrganizationLimits(a.id), { aiCallsPerDay: 100, runsPerDay: 150 }); // defaults without a row

  await c.limits.setOrganizationLimits(a.id, { aiCallsPerDay: 10, runsPerDay: 5 });
  assert.equal(await c.quota.checkNewTurn(a.id, "booking_agent", NOW), null);
  await c.meter.bump(a.id, { ai_calls: 10 }, NOW);
  assert.equal((await c.quota.checkNewTurn(a.id, "booking_agent", NOW))?.reason, "organization_ai_calls");
  assert.equal(await c.quota.checkNewTurn(b.id, "booking_agent", NOW), null);

  await c.limits.setOrganizationLimits(a.id, { aiCallsPerDay: 100, runsPerDay: 1 });
  await c.meter.bump(a.id, { runs: 1 }, NOW);
  assert.equal((await c.quota.checkNewTurn(a.id, "booking_agent", NOW))?.reason, "organization_runs");

  // tomorrow's quota day starts fresh
  assert.equal(await c.quota.checkNewTurn(a.id, "booking_agent", new Date("2030-06-10T20:00:00Z")), null);
});

test("a running turn may finish a little past the allowance, not forever", async () => {
  const a = await makeOrganization("Grace");
  await c.limits.setOrganizationLimits(a.id, { aiCallsPerDay: 20, runsPerDay: 50 });
  await c.meter.bump(a.id, { ai_calls: 20 }, new Date());
  assert.equal(await c.quota.callBudgetExhausted(a.id), false);
  await c.meter.bump(a.id, { ai_calls: c.quota.CALL_GRACE }, new Date());
  assert.equal(await c.quota.callBudgetExhausted(a.id), true);
});

test("new turns stop at 90% of the platform's free pool, for every organization", async () => {
  const a = await makeOrganization("Pool A");
  const pool0 = await c.quota.platformPool("booking_agent", NOW);
  assert.ok(pool0 && pool0.limit > 0);
  assert.equal(pool0.stopAt, Math.floor(pool0.limit * 0.9));
  // Fill the pool with ledger rows from the owner account (as the cron jobs and other organizations would).
  const owner = process.env.OWNER_USER_ID!;
  await c.pg.exec(`insert into auth.users(id, email) values ('${owner}', 'o@example.com') on conflict do nothing`);
  const rows = Array.from({ length: pool0.stopAt }, () => ({ userId: owner, provider: "gemini" as const, model: pool0.model, cached: false, createdAt: NOW }));
  await c.db.insert(c.schema.aiUsage).values(rows);
  const refusal = await c.quota.checkNewTurn(a.id, "booking_agent", NOW);
  assert.equal(refusal?.reason, "platform");
  assert.match(refusal!.message, /contact the business/);
  // an owner-side summary reports it as "closed" without exposing pool numbers
  const sum = await c.quota.organizationQuotaSummary(a.id, "booking_agent", NOW);
  assert.equal(sum.closed?.reason, "platform");
  assert.equal("pool" in sum, false);
  await c.pg.exec("delete from ai_usage");
});

test("a chat turn is metered: messages and runs counted, refusals counted, failures counted", async () => {
  const organization = await makeOrganization("Chat Meter");
  await c.manage.updateOrganizationSettings(organization, { timezone: "Asia/Kolkata", settings: {} as never });
  await c.limits.setOrganizationLimits(organization.id, { aiCallsPerDay: 100, runsPerDay: 1 });
  const m = scripted([reply("Hi!")]);
  const deps = { llm: m.llm, now: NOW, minGapMs: 0 };
  const r = await c.chat.handleCustomerMessage(organization, "tok-meter", "hello", deps);
  assert.ok(r.ok);
  const refused = await c.chat.handleCustomerMessage(organization, "tok-meter", "again", deps);
  assert.ok(!refused.ok && refused.code === "busy");
  const used = await c.meter.usageToday(organization.id, NOW);
  assert.deepEqual([used.messages, used.runs, used.refused, used.failed_runs], [1, 1, 1, 0]);

  const down = await makeOrganization("Outage Meter");
  const boom = { llm: (async () => { throw new Error("quota exceeded"); }) as never, now: NOW, minGapMs: 0 };
  const f = await c.chat.handleCustomerMessage(down, "tok-down", "hello", boom);
  assert.ok(f.ok && f.status === "failed");
  assert.equal((await c.meter.usageToday(down.id, NOW)).failed_runs, 1);
});

test("the owner's report has the week, the month and the per-agent runs", async () => {
  const organization = await makeOrganization("Report");
  await c.meter.bump(organization.id, { ai_calls: 40, runs: 8, messages: 8, input_tokens: 4000, output_tokens: 400 }, NOW);
  const rep = await c.report.organizationUsageReport(organization.id, "booking_agent", NOW);
  assert.equal(rep.week.length, 7);
  assert.equal(rep.week.at(-1)!.counts.ai_calls, 40);
  assert.equal(rep.month.ai_calls, 40);
  assert.equal(rep.summary.aiCalls.pct, 40);
  assert.equal(rep.summary.aiCalls.state, "ok");
  await c.meter.bump(organization.id, { ai_calls: 45 }, NOW);
  assert.equal((await c.report.organizationUsageReport(organization.id, "booking_agent", NOW)).summary.aiCalls.state, "warn");
});

test("blocked requests are tallied per organization without a database write per request", async () => {
  const organization = await makeOrganization("Blocked Organization");
  c.blocked.resetBlockedTally();
  const t0 = Date.now();
  for (let i = 0; i < 25; i++) await c.blocked.recordBlocked(organization.slug, t0 + i); // within one flush window
  const today = await c.meter.usageToday(organization.id, new Date(t0));
  assert.equal(today.blocked, 1); // the first request flushed; the other 24 are held in memory
  await c.blocked.recordBlocked(organization.slug, t0 + 11_000);
  assert.equal((await c.meter.usageToday(organization.id, new Date(t0))).blocked, 1 + 25);
});
