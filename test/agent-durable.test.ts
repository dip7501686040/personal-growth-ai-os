import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";
import { reply, scripted, tool } from "./helpers/script";

// The durable-execution logic without Cloudflare: a fake `step` that stores results as JSON (like Workflows
// does) and replays them, and a fake `waitForEvent`.
type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const chat = await import("../src/execution-plane/graph/chat");
  const wait = await import("../src/execution-plane/graph/approval-wait");
  const dispatch = await import("../src/execution-plane/graph/dispatch");
  const runner = await import("../src/execution-plane/graph/runner");
  const manage = await import("../src/domain/booking/manage");
  const omanage = await import("../src/domain/orders/manage");
  const organizationsSvc = await import("../src/domain/organizations/service");
  const { getAgent } = await import("../src/control-plane/registry");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, chat, wait, dispatch, runner, manage, omanage, organizationsSvc, getAgent, eq: drizzle.eq };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

const NOW = new Date("2030-06-09T00:00:00Z");
const MON = "2030-06-10";

async function makeOrganization(name: string) {
  const organization = await c.organizationsSvc.createOrganization({ name });
  await c.manage.updateOrganizationSettings(organization, { timezone: "Asia/Kolkata" });
  const fresh = (await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, organization.id)))[0];
  await c.manage.setWeeklyHours(fresh, [{ weekday: 1, opensAt: "09:00", closesAt: "12:00" }]);
  const serviceId = await c.manage.saveService(fresh, { name: "Haircut", durationMin: 30, price: 250 });
  await c.organizationsSvc.setOrganizationAgent(fresh.id, "booking_agent", true);
  return { organization: fresh, serviceId };
}

/** Like step.do: runs once per name, stores the JSON, returns the stored copy afterwards. */
function replayableSteps() {
  const store = new Map<string, string>();
  const ran: string[] = [];
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    if (store.has(name)) return JSON.parse(store.get(name)!) as T;
    ran.push(name);
    const v = await fn();
    store.set(name, JSON.stringify(v ?? null));
    return JSON.parse(store.get(name)!) as T;
  };
  return { step: step as never, store, ran };
}

const script = scripted;

async function pendingTurn(name: string) {
  const { organization, serviceId } = await makeOrganization(name);
  const m = script([
    tool("handoff", { agent: "booking_scheduler", task: "book" }),
    tool("create_booking", { service_id: serviceId, date: MON, time: "10:00", customer_name: "Asha Rao", customer_phone: "9876543210" }),
    reply("Request received — the organization will confirm shortly."),
  ]);
  const prepared = await c.chat.prepareTurn(organization, "tok", "book haircut monday 10", { now: NOW, minGapMs: 0 });
  assert.ok(prepared.ok);
  const steps = replayableSteps();
  const out = await c.chat.executeTurn(prepared.params, { step: steps.step, llm: m.llm });
  return { organization, params: prepared.params, out, steps, m };
}

test("a turn replayed from stored steps calls no model and writes nothing twice", async () => {
  const { organization, params, out, steps, m } = await pendingTurn("Replay Salon");
  assert.equal(out.status, "waiting_for_approval");
  assert.equal(m.calls(), 3);

  const events = async () => (await c.db.select().from(c.schema.agentEvents).where(c.eq(c.schema.agentEvents.agentRunId, params.runId))).length;
  const before = { events: await events(), bookings: (await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id))).length };

  // The Workflow re-runs run() from the top after a restart: every step answers from storage.
  steps.ran.length = 0;
  const again = await c.chat.executeTurn(params, { step: steps.step, llm: (async () => { throw new Error("model must not be called on replay"); }) as never });
  assert.deepEqual(steps.ran, []);
  assert.equal(again.reply, out.reply);
  assert.equal(await events(), before.events);
  assert.equal((await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id))).length, before.bookings);
  const msgs = await c.chat.listConversation(organization, "tok");
  assert.deepEqual(msgs.map((x) => x.role), ["customer", "agent"]);
});

test("a finalize that runs twice posts the reply once", async () => {
  const { params, organization } = await pendingTurn("Twice Salon");
  // a fresh step store forces every step to run again, including 'finalize'
  const fresh = replayableSteps();
  await c.chat.executeTurn(params, { step: fresh.step, llm: script([reply("Hello again")]).llm });
  const msgs = await c.chat.listConversation(organization, "tok");
  assert.equal(msgs.filter((x) => x.role === "agent").length, 1);
});

function fakeWait(steps: ReturnType<typeof replayableSteps>, onEvent: () => Promise<void> | "timeout") {
  const waits: { name: string; type: string; timeoutMs: number }[] = [];
  return {
    waits,
    wait: {
      do: steps.step,
      waitForEvent: async (name: string, o: { type: string; timeoutMs: number }) => {
        waits.push({ name, ...o });
        const r = onEvent();
        if (r === "timeout") throw new Error("timeout");
        await r;
      },
    },
  };
}

test("the owner approving wakes the wait and the run ends completed", async () => {
  const { organization, params, steps } = await pendingTurn("Approve Salon");
  const [b] = await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id));
  const f = fakeWait(steps, async () => { assert.ok((await c.manage.decideBooking(organization, b.id, "approve")).ok); });
  const result = await c.wait.awaitOwnerDecision(params, f.wait as never);
  assert.equal(result, "decided");
  assert.equal(f.waits.length, 1);
  assert.equal(f.waits[0].type, c.wait.OWNER_DECISION_EVENT);
  // the scheduler's hitl.timeout (12 h) minus the time already spent
  assert.ok(f.waits[0].timeoutMs <= 12 * 3600_000 && f.waits[0].timeoutMs > 12 * 3600_000 - 60_000);
  const [run] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.id, params.runId));
  assert.equal(run.status, "completed");
  assert.equal((await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.id, b.id)))[0].status, "confirmed");
});

test("no answer before the timeout: the booking is rejected, the customer is told, the run closes", async () => {
  const { organization, params, steps } = await pendingTurn("Timeout Salon");
  const f = fakeWait(steps, () => "timeout");
  const result = await c.wait.awaitOwnerDecision(params, f.wait as never);
  assert.equal(result, "expired");
  const [b] = await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id));
  assert.equal(b.status, "cancelled");
  const approvals = await c.db.select().from(c.schema.approvals).where(c.eq(c.schema.approvals.organizationId, organization.id));
  assert.ok(approvals.every((a) => a.status === "rejected"));
  const last = (await c.chat.listConversation(organization, "tok")).at(-1);
  assert.equal(last?.role, "owner");
  assert.match(last!.content, /didn't get back to you/);
  const [run] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.id, params.runId));
  assert.equal(run.status, "completed");
  const events = await c.db.select().from(c.schema.agentEvents).where(c.eq(c.schema.agentEvents.agentRunId, params.runId));
  assert.ok(events.some((e) => e.step === "approval" && /timed out/.test(e.message)));
});

test("an approval that was already decided doesn't wait at all", async () => {
  const { organization, params, steps } = await pendingTurn("Decided Salon");
  const [b] = await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id));
  await c.manage.decideBooking(organization, b.id, "reject");
  const f = fakeWait(steps, () => "timeout");
  assert.equal(await c.wait.awaitOwnerDecision(params, f.wait as never), "decided");
  assert.equal(f.waits.length, 0);
});

test("approval policy comes from the YAML of the agent that asks for approval", () => {
  assert.deepEqual(c.wait.approvalPolicyOf(c.getAgent("booking_agent")!), { timeoutMs: 12 * 3600_000, onTimeout: "reject" });
  assert.deepEqual(c.wait.approvalPolicyOf(c.getAgent("order_agent")!), { timeoutMs: 2 * 3600_000, onTimeout: "reject" });
});

test("with a durable executor the API call returns at once; one turn at a time per chat", async () => {
  const { organization } = await makeOrganization("Dispatch Salon");
  const started: unknown[] = [];
  const events: { runId: string; type: string }[] = [];
  c.dispatch.setTurnDispatcher({
    start: async (p) => { started.push(p); },
    sendEvent: async (runId, type) => { events.push({ runId, type }); },
  });
  try {
    const r = await c.chat.submitCustomerMessage(organization, "tok", "hello", { minGapMs: 0, now: NOW });
    assert.ok(r.ok && "processing" in r);
    assert.equal(started.length, 1);

    // the first turn hasn't finished: a second message in the same chat is held back
    const second = await c.chat.submitCustomerMessage(organization, "tok", "hello??", { minGapMs: 0, now: NOW });
    assert.ok(!second.ok && second.code === "rate_limited");
    assert.equal(started.length, 1);
    // another browser isn't blocked
    assert.ok((await c.chat.submitCustomerMessage(organization, "other", "hi", { minGapMs: 0, now: NOW })).ok);

    // the executor then runs the turn; afterwards the chat is free again
    const out = await c.chat.executeTurn(started[0] as never, { llm: script([reply("Hi! How can I help?")]).llm });
    assert.equal(out.status, "completed");
    const third = await c.chat.submitCustomerMessage(organization, "tok", "book please", { minGapMs: 0, now: NOW });
    assert.ok(third.ok && "processing" in third);

    await c.dispatch.notifyOwnerDecision("run-123");
    await c.dispatch.notifyOwnerDecision(null);
    assert.deepEqual(events, [{ runId: "run-123", type: "owner-decision" }]);
  } finally {
    c.dispatch.setTurnDispatcher(undefined);
  }
});

test("if the executor refuses to start, the customer gets a reply and the run is marked failed", async () => {
  const { organization } = await makeOrganization("Refuse Salon");
  c.dispatch.setTurnDispatcher({ start: async () => { throw new Error("instance limit"); }, sendEvent: async () => {} });
  try {
    const r = await c.chat.submitCustomerMessage(organization, "tok", "hello", { minGapMs: 0, now: NOW });
    assert.ok(r.ok && !("processing" in r) && r.status === "failed");
    const [run] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.id, r.runId));
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /instance limit/);
    assert.equal((await c.chat.listConversation(organization, "tok")).at(-1)?.role, "agent");
  } finally {
    c.dispatch.setTurnDispatcher(undefined);
  }
});

test("a turn tells the watchers what it is doing, then that the reply is in, then that it is over", async () => {
  const { organization, serviceId } = await makeOrganization("Stream Salon");
  const seen: { conversationId: string; event: unknown }[] = [];
  c.dispatch.setTurnDispatcher({
    start: async () => {},
    sendEvent: async () => {},
    publish: async (conversationId, event) => { seen.push({ conversationId, event }); },
  });
  try {
    const prepared = await c.chat.prepareTurn(organization, "tok", "book", { now: NOW, minGapMs: 0 });
    assert.ok(prepared.ok);
    const m = script([
      tool("handoff", { agent: "booking_scheduler", task: "book" }),
      tool("check_availability", { service_id: serviceId, date: MON }),
      reply("Free at 10:00 and 10:30."),
    ]);
    await c.chat.executeTurn(prepared.params, { llm: m.llm });
    const events = seen.map((x) => x.event as { type: string; text?: string });
    assert.ok(seen.every((x) => x.conversationId === prepared.params.conversationId));
    assert.deepEqual(events.map((e) => e.type), ["status", "status", "sync", "done"]);
    assert.deepEqual(events.filter((e) => e.type === "status").map((e) => e.text), ["Looking into that…", "Checking availability…"]);

    // the owner's decision on a booking nudges the chat too
    seen.length = 0;
    const pending = script([
      tool("handoff", { agent: "booking_scheduler", task: "book" }),
      tool("create_booking", { service_id: serviceId, date: MON, time: "10:00", customer_name: "Asha Rao", customer_phone: "9876543210" }),
      reply("Request received — the organization will confirm."),
    ]);
    const p2 = await c.chat.prepareTurn(organization, "tok", "book 10", { now: NOW, minGapMs: 0 });
    assert.ok(p2.ok);
    await c.chat.executeTurn(p2.params, { llm: pending.llm });
    seen.length = 0;
    const [b] = await c.db.select().from(c.schema.bookings).where(c.eq(c.schema.bookings.organizationId, organization.id));
    await c.manage.decideBooking(organization, b.id, "approve");
    assert.deepEqual(seen.map((x) => x.event), [{ type: "sync" }]);
    assert.equal(seen[0].conversationId, p2.params.conversationId);
  } finally {
    c.dispatch.setTurnDispatcher(undefined);
  }
});

test("conversationIdFor finds a browser's own conversation and nobody else's", async () => {
  const { organization } = await makeOrganization("Lookup Salon");
  const r = await c.chat.prepareTurn(organization, "token-one", "hi", { now: NOW, minGapMs: 0 });
  assert.ok(r.ok);
  assert.equal(await c.chat.conversationIdFor(organization, "token-one"), r.params.conversationId);
  assert.equal(await c.chat.conversationIdFor(organization, "token-two"), null);
  assert.equal(await c.chat.conversationIdFor(organization, "token-one", "order_agent"), null);
});
