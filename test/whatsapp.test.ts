import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";
import { reply, scripted } from "./helpers/script";

// WhatsApp channel: signed webhook in, agent turn, reply out through a fake WhatsApp (nothing leaves the machine).
const APP_SECRET = "test-app-secret";
const VERIFY = "test-verify-token";
process.env.WHATSAPP_APP_SECRET = APP_SECRET;
process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;

type Ctx = Awaited<ReturnType<typeof setup>>;
let c: Ctx;
async function setup() {
  const { pg, db, schema } = await setupTestDb();
  const sig = await import("../src/lib/whatsapp/signature");
  const payload = await import("../src/lib/whatsapp/payload");
  const client = await import("../src/lib/whatsapp/client");
  const inbound = await import("../src/domain/whatsapp/inbound");
  const deliver = await import("../src/domain/whatsapp/deliver");
  const auto = await import("../src/domain/automations/service");
  const sites = await import("../src/domain/websites/service");
  const orgs = await import("../src/domain/organizations/service");
  const route = await import("../src/app/api/whatsapp/webhook/route");
  const rules = await import("../src/lib/ratelimit/rules");
  const drizzle = await import("drizzle-orm");
  return { pg, db, schema, sig, payload, client, inbound, deliver, auto, sites, orgs, route, rules, eq: drizzle.eq, and: drizzle.and };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

type Sent = { phoneNumberId: string; to: string; body: string };
let sent: Sent[] = [];
let sendResult: { ok: true; id: string | null } | { ok: false; permanent: boolean; error: string } = { ok: true, id: "wamid.out" };
beforeEach(() => {
  sent = [];
  sendResult = { ok: true, id: "wamid.out" };
  c.client.setWhatsAppSender(async (m) => (sent.push(m), sendResult));
});

const NOW = new Date("2030-06-09T00:00:00Z");
let seq = 0;
const PHONE_ID = () => `10000000${++seq}`;

/** An organization with the booking agent assigned (website still a draft) and a WhatsApp automation for it. */
async function makeAutomation(status: "draft" | "setup" | "live" | "paused" = "setup", agentId = "booking_agent") {
  const o = await c.orgs.createOrganization({ name: `WA Org ${++seq}` });
  await c.sites.assignAgent(o.id, agentId);
  const created = await c.auto.createAutomation(o.id, { name: "On WhatsApp", kind: "agent" });
  assert.ok(created.ok);
  const phoneNumberId = PHONE_ID();
  const saved = await c.auto.updateAutomation(created.value.id, o.id, { name: "On WhatsApp", kind: "agent", agentId, phone: "+91 90000 00000", phoneNumberId });
  assert.ok(saved.ok, saved.ok ? "" : saved.message);
  const set = await c.auto.setAutomationStatus(created.value.id, status);
  assert.ok(set.ok);
  return { organizationId: o.id, automationId: created.value.id, phoneNumberId };
}

const msg = (phoneNumberId: string, over: Partial<{ from: string; messageId: string; type: string; text: string | null }> = {}) => ({
  phoneNumberId,
  from: "919876543210",
  messageId: `wamid.in.${++seq}`,
  type: "text",
  text: "Hi, do you have a slot on Monday?",
  profileName: "Asha",
  ...over,
});
const deps = (llm: never) => ({ llm, now: NOW, minGapMs: 0 });
const messagesOf = (organizationId: string) => c.db.select().from(c.schema.messages).where(c.eq(c.schema.messages.organizationId, organizationId)).orderBy(c.schema.messages.createdAt);

/* ───────────────────────── protocol ───────────────────────── */

test("a webhook call is accepted only with a valid signature over the exact body", async () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const good = await c.sig.signBody(body, APP_SECRET);
  assert.match(good, /^sha256=[0-9a-f]{64}$/);
  assert.equal(await c.sig.verifySignature(body, good, APP_SECRET), true);
  assert.equal(await c.sig.verifySignature(body + " ", good, APP_SECRET), false, "a changed body");
  assert.equal(await c.sig.verifySignature(body, await c.sig.signBody(body, "other-secret"), APP_SECRET), false, "wrong secret");
  assert.equal(await c.sig.verifySignature(body, null, APP_SECRET), false, "missing header");
  assert.equal(await c.sig.verifySignature(body, good, undefined), false, "no secret configured");
});

test("the inbound payload is reduced to text messages; statuses and malformed entries are ignored", () => {
  const wrap = (value: unknown) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value }] }] });
  const parsed = c.payload.parseInbound(
    wrap({
      metadata: { phone_number_id: "555" },
      contacts: [{ wa_id: "919876543210", profile: { name: "Asha" } }],
      messages: [
        { from: "919876543210", id: "wamid.1", type: "text", text: { body: "hello" } },
        { from: "919876543210", id: "wamid.2", type: "image", image: { id: "x" } },
        { from: "not-a-number", id: "wamid.3", type: "text", text: { body: "bad sender" } },
        { id: "wamid.4", type: "text" },
      ],
    }),
  );
  assert.equal(parsed.length, 2);
  assert.deepEqual([parsed[0].phoneNumberId, parsed[0].from, parsed[0].text, parsed[0].profileName], ["555", "919876543210", "hello", "Asha"]);
  assert.deepEqual([parsed[1].type, parsed[1].text], ["image", null]);
  assert.deepEqual(c.payload.parseInbound(wrap({ metadata: { phone_number_id: "555" }, statuses: [{ id: "wamid.9", status: "delivered" }] })), []);
  assert.deepEqual(c.payload.parseInbound(null), []);
  assert.deepEqual(c.payload.parseInbound({ object: "page", entry: [] }), []);
});

test("the webhook route: handshake needs the verify token, posts need the signature, a valid post is answered 200", async () => {
  const { NextRequest } = await import("next/server");
  const url = "http://localhost:3000/api/whatsapp/webhook";
  const ok = await c.route.GET(new NextRequest(`${url}?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345`));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "12345");
  assert.equal((await c.route.GET(new NextRequest(`${url}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`))).status, 403);
  assert.equal((await c.route.GET(new NextRequest(`${url}?hub.mode=subscribe&hub.challenge=1`))).status, 403);

  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  assert.equal((await c.route.POST(new NextRequest(url, { method: "POST", body }))).status, 403, "unsigned");
  const signed = { "x-hub-signature-256": await c.sig.signBody(body, APP_SECRET) };
  assert.equal((await c.route.POST(new NextRequest(url, { method: "POST", body, headers: signed }))).status, 200);
  const junk = "not json";
  const junkSig = { "x-hub-signature-256": await c.sig.signBody(junk, APP_SECRET) };
  assert.equal((await c.route.POST(new NextRequest(url, { method: "POST", body: junk, headers: junkSig }))).status, 400);
});

test("the webhook has a rate rule and a body-size cap", () => {
  assert.equal(c.rules.rulesFor("POST", "/api/whatsapp/webhook")[0].rule, "whatsapp_webhook");
  assert.equal(c.rules.bodyLimitFor("POST", "/api/whatsapp/webhook"), 512 * 1024);
});

/* ───────────────────────── a conversation ───────────────────────── */

test("a customer's message gets the agent's reply on WhatsApp, in a conversation keyed by their number", async () => {
  const a = await makeAutomation("setup");
  const m = scripted([reply("Hi Asha! Yes, Monday has slots.")]);
  const input = msg(a.phoneNumberId);
  const out = await c.inbound.handleInboundMessage(input, deps(m.llm));
  assert.equal(out.status, "accepted");

  assert.deepEqual(sent, [{ phoneNumberId: a.phoneNumberId, to: "919876543210", body: "Hi Asha! Yes, Monday has slots." }]);
  const [conv] = await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.organizationId, a.organizationId));
  assert.deepEqual([conv.channel, conv.externalId, conv.channelAccount], ["whatsapp", "919876543210", a.phoneNumberId]);
  const rows = await messagesOf(a.organizationId);
  assert.deepEqual(rows.map((r) => r.role), ["customer", "agent"]);
  assert.equal(rows[0].externalId, input.messageId);
  assert.ok(rows[1].deliveredAt, "the reply is marked delivered");
  const [run] = await c.db.select().from(c.schema.agentRuns).where(c.eq(c.schema.agentRuns.organizationId, a.organizationId));
  assert.equal((run.inputSummary as { channel: string }).channel, "whatsapp");
});

test("a message Meta delivers twice is answered once", async () => {
  const a = await makeAutomation("live");
  const m = scripted([reply("Hello!")]);
  const input = msg(a.phoneNumberId);
  assert.equal((await c.inbound.handleInboundMessage(input, deps(m.llm))).status, "accepted");
  assert.equal((await c.inbound.handleInboundMessage(input, deps(m.llm))).status, "duplicate");
  assert.equal(sent.length, 1);
  assert.equal(m.calls(), 1);
  assert.equal((await messagesOf(a.organizationId)).filter((r) => r.role === "customer").length, 1);
});

test("a number with no active automation, a planned or paused one, or a suspended organization is ignored silently", async () => {
  const m = scripted([]);
  const unknown = await c.inbound.handleInboundMessage(msg("99999999999"), deps(m.llm));
  assert.equal(unknown.status, "ignored");
  for (const status of ["draft", "paused"] as const) {
    const a = await makeAutomation(status);
    assert.equal((await c.inbound.handleInboundMessage(msg(a.phoneNumberId), deps(m.llm))).status, "ignored", status);
  }
  const s = await makeAutomation("live");
  await c.orgs.setOrganizationStatus(s.organizationId, "suspended");
  assert.equal((await c.inbound.handleInboundMessage(msg(s.phoneNumberId), deps(m.llm))).status, "ignored");
  assert.equal(sent.length, 0);
  assert.equal(m.calls(), 0);
});

test("a photo or voice note gets a short 'text only' reply and costs no model call", async () => {
  const a = await makeAutomation("live");
  const m = scripted([]);
  const out = await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "image", text: null }), deps(m.llm));
  assert.equal(out.status, "unsupported");
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /text messages/);
  assert.equal(m.calls(), 0);
});

test("a refused message (too long) is answered with the reason, and no model call is made", async () => {
  const a = await makeAutomation("live");
  const m = scripted([]);
  const out = await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { text: "x".repeat(700) }), deps(m.llm));
  assert.equal(out.status, "refused");
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /under 600 characters/);
  assert.equal(m.calls(), 0);
});

test("a WhatsApp chat doesn't need the website to be live, and the same customer on two agents gets two conversations", async () => {
  const a = await makeAutomation("live", "order_agent");
  assert.equal(await c.sites.isWebsiteLive(a.organizationId, "order_agent"), false);
  const m = scripted([reply("Here is our menu…")]);
  assert.equal((await c.inbound.handleInboundMessage(msg(a.phoneNumberId), deps(m.llm))).status, "accepted");
  assert.equal(sent.length, 1);
  const [conv] = await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.organizationId, a.organizationId));
  assert.equal(conv.externalId, "919876543210:order_agent");
});

/* ───────────────────────── delivery ───────────────────────── */

async function chatWithCustomerMessage(at: Date) {
  const a = await makeAutomation("live");
  const [conv] = await c.db
    .insert(c.schema.conversations)
    .values({ organizationId: a.organizationId, channel: "whatsapp", externalId: "919811112222", channelAccount: a.phoneNumberId })
    .returning();
  await c.db.insert(c.schema.messages).values({ organizationId: a.organizationId, conversationId: conv.id, role: "customer", content: "hi", createdAt: at });
  const owner = async (content: string) =>
    (await c.db.insert(c.schema.messages).values({ organizationId: a.organizationId, conversationId: conv.id, role: "owner", content }).returning())[0];
  return { a, conv, owner };
}

test("the owner's decision reaches the customer on WhatsApp, once", async () => {
  const { a, conv, owner } = await chatWithCustomerMessage(new Date(Date.now() - 3_600_000));
  await owner("Good news — your booking is confirmed.");
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 1, failed: 0, retryable: 0 });
  assert.deepEqual(sent, [{ phoneNumberId: a.phoneNumberId, to: "919811112222", body: "Good news — your booking is confirmed." }]);
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 0, failed: 0, retryable: 0 });
  assert.equal(sent.length, 1);
});

test("outside the 24-hour window nothing is sent and the message says why", async () => {
  const { conv, owner } = await chatWithCustomerMessage(new Date(Date.now() - 30 * 3_600_000));
  const m = await owner("Your booking is confirmed.");
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 0, failed: 1, retryable: 0 });
  assert.equal(sent.length, 0);
  const [row] = await c.db.select().from(c.schema.messages).where(c.eq(c.schema.messages.id, m.id));
  assert.match(row.deliveryError ?? "", /24-hour/);
  assert.equal(row.deliveredAt, null);
});

test("a passing failure keeps the message for a retry, in order; a refusal from Meta is recorded and not retried", async () => {
  const { conv, owner } = await chatWithCustomerMessage(new Date(Date.now() - 3_600_000));
  await owner("first");
  await owner("second");
  sendResult = { ok: false, permanent: false, error: "HTTP 503" };
  const errors = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 0, failed: 0, retryable: 1 });
  } finally {
    console.error = errors;
  }
  assert.equal(sent.length, 1, "it stopped at the first failure so order is kept");

  sendResult = { ok: true, id: "wamid.out" };
  assert.equal(await c.deliver.retryUndelivered(), 2);
  assert.deepEqual(sent.slice(1).map((s) => s.body), ["first", "second"]);

  const bad = await owner("third");
  sendResult = { ok: false, permanent: true, error: "HTTP 400 — 131026 undeliverable" };
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 0, failed: 1, retryable: 0 });
  const [row] = await c.db.select().from(c.schema.messages).where(c.eq(c.schema.messages.id, bad.id));
  assert.match(row.deliveryError ?? "", /131026/);
  sendResult = { ok: true, id: "wamid.out" };
  assert.equal((await c.deliver.deliverPending(conv.id)).sent, 0, "a refused message is not retried");
});

test("web chats are untouched: nothing is sent for them", async () => {
  const o = await c.orgs.createOrganization({ name: "Web Only" });
  const [conv] = await c.db.insert(c.schema.conversations).values({ organizationId: o.id, channel: "web", externalId: "abc" }).returning();
  await c.db.insert(c.schema.messages).values({ organizationId: o.id, conversationId: conv.id, role: "agent", content: "hello" });
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 0, failed: 0, retryable: 0 });
  assert.equal(sent.length, 0);
});

/* ───────────────────────── automations ───────────────────────── */

test("an agent automation needs Meta's phone number id to go live, and two automations can't share one", async () => {
  const o = await c.orgs.createOrganization({ name: "Id Org" });
  await c.sites.assignAgent(o.id, "booking_agent");
  const created = await c.auto.createAutomation(o.id, { name: "Alpha", kind: "agent" });
  assert.ok(created.ok);
  const base = { name: "Alpha", kind: "agent", agentId: "booking_agent", phone: "+91 90000 00000" };
  await c.auto.updateAutomation(created.value.id, o.id, { ...base, phoneNumberId: "" });
  const noId = await c.auto.setAutomationStatus(created.value.id, "live");
  assert.ok(!noId.ok && /phone number ID/.test(noId.message));
  assert.equal((await c.auto.updateAutomation(created.value.id, o.id, { ...base, phoneNumberId: "my phone" })).ok, false);

  const id = PHONE_ID();
  assert.equal((await c.auto.updateAutomation(created.value.id, o.id, { ...base, phoneNumberId: id })).ok, true);
  assert.equal((await c.auto.setAutomationStatus(created.value.id, "live")).ok, true);

  const other = await c.auto.createAutomation(o.id, { name: "Beta", kind: "agent" });
  assert.ok(other.ok);
  const dup = await c.auto.updateAutomation(other.value.id, o.id, { ...base, name: "Beta", phoneNumberId: id });
  assert.ok(!dup.ok && /already used/.test(dup.message));
});
