import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb } from "./helpers/db";
import { reply, scripted } from "./helpers/script";

// WhatsApp channel: signed webhook in, agent turn, reply out through a fake WhatsApp (nothing leaves the machine).
const APP_SECRET = "test-app-secret";
const VERIFY = "test-verify-token";
process.env.WHATSAPP_APP_SECRET = APP_SECRET;
process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;
process.env.WHATSAPP_WABA_ID = "123456789012345";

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

const msg = (phoneNumberId: string, over: Partial<{ from: string; messageId: string; type: string; text: string | null; media: { id: string; mime: string | null; voice: boolean } | null }> = {}) => ({
  phoneNumberId,
  from: "919876543210",
  messageId: `wamid.in.${++seq}`,
  type: "text",
  text: "Hi, do you have a slot on Monday?",
  media: null as { id: string; mime: string | null; voice: boolean } | null,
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
  assert.match(sent[0].body, /type your message/);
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

/* ───────────────────────── the customer's number, and a rejected token ───────────────────────── */

test("the agent is told the customer's verified WhatsApp number, so it never asks for it", async () => {
  const a = await makeAutomation("setup");
  const m = scripted([reply("Sure!")]);
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { from: "919876543210" }), deps(m.llm));
  assert.match(m.asked[0].prompt, /WhatsApp from the verified number \+919876543210/);
  assert.match(m.asked[0].prompt, /without asking/);
});

test("a web chat gets no WhatsApp number in the agent's instructions", async () => {
  const { customerContext } = await import("../src/execution-plane/graph/runner");
  assert.equal(customerContext(undefined), "");
  assert.match(customerContext({ channel: "whatsapp", phone: "+15550001111" }), /\+15550001111/);
});

test("a rejected access token (401 / code 190) is kept for retry; other 4xx are final", async () => {
  assert.equal(c.client.isPermanentFailure(401), false);
  assert.equal(c.client.isPermanentFailure(400, 190), false);
  assert.equal(c.client.isPermanentFailure(400, 131030), true, "recipient not allowed");
  assert.equal(c.client.isPermanentFailure(403), true);
  assert.equal(c.client.isPermanentFailure(429), false);
  assert.equal(c.client.isPermanentFailure(500), false);
});

test("a reply that hit a rejected token goes out once the token is fixed", async () => {
  const a = await makeAutomation("setup");
  sendResult = { ok: false, permanent: false, error: "HTTP 401 — 190 Authentication Error" };
  const m = scripted([reply("Hello!")]);
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId), deps(m.llm));
  const [conv] = await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.organizationId, a.organizationId));
  let rows = await messagesOf(a.organizationId);
  assert.equal(rows[1].deliveredAt, null);
  assert.equal(rows[1].deliveryError, null, "not marked as failed for good");
  sendResult = { ok: true, id: "wamid.out2" };
  assert.deepEqual(await c.deliver.deliverPending(conv.id), { sent: 1, failed: 0, retryable: 0 });
  rows = await messagesOf(a.organizationId);
  assert.ok(rows[1].deliveredAt);
});

/* ───────────────────────── the conversations page ───────────────────────── */

test("conversations are listed per organization with the customer's number and what didn't reach them", async () => {
  const conv = await import("../src/domain/conversations/service");
  const a = await makeAutomation("setup");
  const other = await makeAutomation("setup");
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { from: "919876543210" }), deps(scripted([reply("Hello!")]).llm));
  sendResult = { ok: false, permanent: true, error: "HTTP 400 — 131030 Recipient phone number not in allowed list" };
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { from: "919811111111" }), deps(scripted([reply("Hi there")]).llm));

  const rows = await conv.listOrganizationConversations(a.organizationId);
  assert.deepEqual(rows.map((r) => r.customer).sort(), ["+919811111111", "+919876543210"]);
  assert.equal(rows.find((r) => r.customer === "+919811111111")!.undelivered, 1);
  assert.equal(rows.find((r) => r.customer === "+919876543210")!.undelivered, 0);
  assert.equal((await conv.listOrganizationConversations(other.organizationId)).length, 0, "another organization sees none of them");

  const failed = rows.find((r) => r.customer === "+919811111111")!;
  const detail = await conv.getConversationDetail(a.organizationId, failed.id);
  assert.deepEqual(detail!.messages.map((m) => [m.role, m.delivery]), [["customer", "n/a"], ["agent", "failed"]]);
  assert.match(detail!.messages[1].deliveryError ?? "", /131030/);
  assert.equal(await conv.getConversationDetail(other.organizationId, failed.id), null, "not readable from another organization");
});

test("'Send again' retries a chat's undelivered replies, and only within its own organization", async () => {
  const conv = await import("../src/domain/conversations/service");
  const a = await makeAutomation("setup");
  const other = await makeAutomation("setup");
  sendResult = { ok: false, permanent: true, error: "HTTP 400 — 131030 not allowed" };
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId), deps(scripted([reply("Hello!")]).llm));
  const [row] = await conv.listOrganizationConversations(a.organizationId);
  assert.equal(row.undelivered, 1);

  assert.equal(await conv.resendUndelivered(other.organizationId, row.id), null, "another organization can't trigger it");
  sendResult = { ok: true, id: "wamid.again" };
  assert.deepEqual(await conv.resendUndelivered(a.organizationId, row.id), { sent: 1, failed: 0, retryable: 0 });
  assert.equal((await conv.listOrganizationConversations(a.organizationId))[0].undelivered, 0);
});

/* ───────────────────────── message templates (after the 24-hour window) ───────────────────────── */

import type { GraphRequest, GraphResult } from "../src/lib/whatsapp/graph";
let graphCalls: GraphRequest[] = [];
let graphReply: (r: GraphRequest) => GraphResult = () => ({ ok: true, status: 200, json: {} });
async function fakeGraph() {
  const g = await import("../src/lib/whatsapp/graph");
  graphCalls = [];
  graphReply = () => ({ ok: true, status: 200, json: {} });
  g.setGraphCall(async (r) => (graphCalls.push(r), graphReply(r)));
}

test("every template follows Meta's rules: variables never first or last, one example per variable", async () => {
  const t = await import("../src/domain/whatsapp/templates");
  for (const [key, def] of Object.entries(t.TEMPLATE_DEFS)) {
    const vars = [...def.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    assert.ok(!/^\{\{/.test(def.body) && !/\}\}\.?$/.test(def.body), `${key}: starts or ends with a variable`);
    assert.equal(def.example.length, Math.max(...vars), `${key}: an example for each variable`);
    assert.match(key, /^[a-z_]+$/);
  }
  assert.equal(t.cleanParam("  Glow \n  Salon  "), "Glow Salon");
  assert.equal(t.cleanParam("  "), "-");
  assert.equal(t.renderTemplate("order_ready", ["Spice Corner", "D4E5F6"]), "Good news — your order D4E5F6 from Spice Corner is ready. Please message us if you have any questions.");
});

test("submitting a template sends Meta the text with examples, and the answer is kept", async () => {
  const t = await import("../src/domain/whatsapp/templates");
  await fakeGraph();
  graphReply = () => ({ ok: true, status: 200, json: { id: "555111", status: "PENDING", category: "UTILITY" } });
  assert.deepEqual(await t.submitTemplate("booking_confirmed"), { ok: true, status: "pending" });
  const [call] = graphCalls;
  assert.equal(call.method, "POST");
  assert.equal(call.path, "123456789012345/message_templates");
  const body = call.body as { name: string; language: string; category: string; components: { type: string; text: string; example: { body_text: string[][] } }[] };
  assert.deepEqual([body.name, body.language, body.category], ["booking_confirmed", "en", "UTILITY"]);
  assert.equal(body.components[0].text, t.TEMPLATE_DEFS.booking_confirmed.body);
  assert.deepEqual(body.components[0].example.body_text, [[...t.TEMPLATE_DEFS.booking_confirmed.example]]);
  const listed = (await t.listTemplates()).find((x) => x.key === "booking_confirmed")!;
  assert.deepEqual([listed.status, listed.metaTemplateId], ["pending", "555111"]);
  assert.equal(await t.approvedTemplate("booking_confirmed"), null, "pending isn't sendable");
});

test("Meta's refusal is shown as it is; 'already exists' picks up the template's current state", async () => {
  const t = await import("../src/domain/whatsapp/templates");
  await fakeGraph();
  graphReply = () => ({ ok: false, status: 400, code: 100, error: "HTTP 400 — 100 Invalid parameter" });
  const refused = await t.submitTemplate("order_ready");
  assert.ok(!refused.ok && /Invalid parameter/.test(refused.message));

  graphReply = (r) =>
    r.method === "POST"
      ? { ok: false, status: 400, code: 100, error: "HTTP 400 — 100 Content in this language already exists" }
      : { ok: true, status: 200, json: { data: [{ id: "777", name: "order_ready", status: "APPROVED", language: "en_US" }] } };
  assert.deepEqual(await t.submitTemplate("order_ready"), { ok: true, status: "approved" });
  assert.deepEqual(await t.approvedTemplate("order_ready"), { name: "order_ready", language: "en" });
});

test("Meta's approval and rejection arrive on the signed webhook", async () => {
  const t = await import("../src/domain/whatsapp/templates");
  const { NextRequest } = await import("next/server");
  const post = async (value: Record<string, unknown>) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "123456789012345", changes: [{ field: "message_template_status_update", value }] }] });
    const res = await c.route.POST(new NextRequest("https://app.test/api/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": await c.sig.signBody(body, APP_SECRET) } }));
    assert.equal(res.status, 200);
  };
  await post({ event: "APPROVED", message_template_id: 1689556908129832, message_template_name: "order_accepted", message_template_language: "en_US", reason: "NONE" });
  assert.deepEqual(await t.approvedTemplate("order_accepted"), { name: "order_accepted", language: "en" });
  await post({ event: "REJECTED", message_template_id: 1, message_template_name: "order_rejected", message_template_language: "en", reason: "INCORRECT_CATEGORY" });
  const rejected = (await t.listTemplates()).find((x) => x.key === "order_rejected")!;
  assert.deepEqual([rejected.status, rejected.reason], ["rejected", "INCORRECT_CATEGORY"]);
  await post({ event: "PAUSED", message_template_id: 2, message_template_name: "order_accepted", message_template_language: "en", reason: "NONE" });
  assert.equal(await t.approvedTemplate("order_accepted"), null, "a paused template is not sent");
  assert.equal(await t.applyTemplateStatus({ event: "APPROVED", name: "someone_elses_template", language: "en", reason: null, templateId: null }), "ignored");
});

test("an owner's decision after the 24-hour window goes out as the approved template, and waits for approval otherwise", async () => {
  const t = await import("../src/domain/whatsapp/templates");
  const omanage = await import("../src/domain/orders/manage");
  const ordersSvc = await import("../src/domain/orders/service");
  const a = await makeAutomation("setup", "order_agent");
  const [organization] = await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, a.organizationId));
  const item = await omanage.saveCatalogItem(organization, { name: "Croissant", category: "Bakery", price: 2.5 });
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { from: "919876500001" }), deps(scripted([reply("Sure!")]).llm));
  const [conv] = await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.organizationId, a.organizationId));
  // The customer last wrote two days ago.
  await c.db.update(c.schema.messages).set({ createdAt: new Date(Date.now() - 48 * 3600_000) }).where(c.and(c.eq(c.schema.messages.conversationId, conv.id), c.eq(c.schema.messages.role, "customer")));
  sent = [];
  const placed = await ordersSvc.placeOrder(organization, { lines: [{ itemId: item, quantity: 2 }], customerName: "Asha", customerPhone: "+919876500001", fulfillment: "pickup", conversationId: conv.id });
  assert.ok(placed.ok);

  // The template isn't approved yet: the decision is saved on the chat but not sent, with the reason.
  assert.ok((await omanage.decideOrder(organization, placed.order.id, "accept")).ok);
  assert.equal(sent.length, 0);
  let rows = await messagesOf(a.organizationId);
  const decision = rows.find((r) => r.role === "owner")!;
  assert.deepEqual((decision.template as { key: string }).key, "order_accepted");
  assert.match(decision.deliveryError ?? "", /order_accepted.*not approved/);

  // Once Meta approves it, "Send again" delivers it as the template.
  await t.applyTemplateStatus({ event: "APPROVED", name: "order_accepted", language: "en_US", reason: null, templateId: "9" });
  const conversationsSvc = await import("../src/domain/conversations/service");
  assert.deepEqual(await conversationsSvc.resendUndelivered(a.organizationId, conv.id), { sent: 1, failed: 0, retryable: 0 });
  assert.equal(sent.length, 1);
  const out = sent[0] as Sent & { template?: { name: string; language: string; params: string[] } };
  assert.deepEqual(out.template, { name: "order_accepted", language: "en", params: [organization.name, out.template!.params[1]] });
  assert.match(out.template!.params[1], /^[A-Z0-9]+$/i);
  rows = await messagesOf(a.organizationId);
  assert.ok(rows.find((r) => r.role === "owner")!.deliveredAt);
});

test("a message inside the 24-hour window is still plain text, never a template", async () => {
  const omanage = await import("../src/domain/orders/manage");
  const ordersSvc = await import("../src/domain/orders/service");
  const a = await makeAutomation("setup", "order_agent");
  const [organization] = await c.db.select().from(c.schema.organizations).where(c.eq(c.schema.organizations.id, a.organizationId));
  const item = await omanage.saveCatalogItem(organization, { name: "Tea", category: "Drinks", price: 1 });
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { from: "919876500002" }), deps(scripted([reply("Sure!")]).llm));
  const [conv] = await c.db.select().from(c.schema.conversations).where(c.eq(c.schema.conversations.organizationId, a.organizationId));
  sent = [];
  const placed = await ordersSvc.placeOrder(organization, { lines: [{ itemId: item, quantity: 1 }], customerName: "Asha", customerPhone: "+919876500002", fulfillment: "pickup", conversationId: conv.id });
  assert.ok(placed.ok);
  await omanage.decideOrder(organization, placed.order.id, "accept");
  assert.equal(sent.length, 1);
  assert.equal("template" in sent[0], false);
  assert.match(sent[0].body, /accepted your order/);
});

test("the template payload Meta receives has the name, language and the variables in order", async () => {
  const { templatePayload } = await import("../src/lib/whatsapp/client");
  assert.deepEqual(templatePayload("919876543210", { name: "order_ready", language: "en", params: ["Spice Corner", "D4E5F6"] }), {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "919876543210",
    type: "template",
    template: { name: "order_ready", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Spice Corner" }, { type: "text", text: "D4E5F6" }] }] },
  });
});

/* ───────────────────────── adding a shop's own number ───────────────────────── */

async function plainAutomation() {
  const o = await c.orgs.createOrganization({ name: `Onboard Org ${++seq}` });
  await c.sites.assignAgent(o.id, "booking_agent");
  const created = await c.auto.createAutomation(o.id, { name: "On WhatsApp", kind: "agent" });
  assert.ok(created.ok);
  const saved = await c.auto.updateAutomation(created.value.id, o.id, { name: "On WhatsApp", kind: "agent", agentId: "booking_agent", phone: "", phoneNumberId: "" });
  assert.ok(saved.ok);
  return { organizationId: o.id, id: created.value.id };
}
const automationRow = async (id: string) => (await c.db.select().from(c.schema.automations).where(c.eq(c.schema.automations.id, id)))[0];

test("a shop's number goes through add → code → verify → register, one Meta call per step", async () => {
  const n = await import("../src/domain/whatsapp/numbers");
  await fakeGraph();
  const a = await plainAutomation();
  const phoneNumberId = PHONE_ID();
  graphReply = (r) => (r.path.endsWith("/phone_numbers") ? { ok: true, status: 200, json: { id: phoneNumberId } } : { ok: true, status: 200, json: { success: true } });

  assert.deepEqual(await n.addNumber(a.id, { countryCode: "+91", phone: "098765 43210", displayName: "Ravi's Salon" }), { ok: true });
  assert.deepEqual(graphCalls[0], { method: "POST", path: "123456789012345/phone_numbers", body: { cc: "91", phone_number: "919876543210", verified_name: "Ravi's Salon" } });
  let row = await automationRow(a.id);
  assert.deepEqual([row.phoneNumberId, row.phone, row.displayName, row.numberStep], [phoneNumberId, "+91 9876543210", "Ravi's Salon", "added"]);

  assert.deepEqual(await n.requestCode(a.id, "SMS"), { ok: true });
  assert.deepEqual(graphCalls[1], { method: "POST", path: `${phoneNumberId}/request_code`, query: { code_method: "SMS", language: "en_US" } });
  assert.equal((await automationRow(a.id)).numberStep, "code_sent");

  assert.deepEqual(await n.verifyAndRegister(a.id, "123-830"), { ok: true });
  assert.deepEqual(graphCalls[2], { method: "POST", path: `${phoneNumberId}/verify_code`, query: { code: "123830" } });
  const reg = graphCalls[3];
  assert.equal(reg.path, `${phoneNumberId}/register`);
  assert.match((reg.body as { pin: string }).pin, /^\d{6}$/);
  assert.equal((reg.body as { messaging_product: string }).messaging_product, "whatsapp");
  row = await automationRow(a.id);
  assert.deepEqual([row.numberStep, row.status], ["registered", "setup"], "ready to test, not live");
  assert.equal(JSON.stringify(row).includes((reg.body as { pin: string }).pin), false, "the PIN is not kept");
});

test("each step refuses out of order, and shows Meta's own reason when Meta says no", async () => {
  const n = await import("../src/domain/whatsapp/numbers");
  await fakeGraph();
  const a = await plainAutomation();
  assert.ok(!(await n.requestCode(a.id, "SMS")).ok, "no code before the number is added");
  assert.ok(!(await n.verifyAndRegister(a.id, "123456")).ok);
  assert.ok(!(await n.addNumber(a.id, { countryCode: "91", phone: "12", displayName: "Ravi" })).ok, "a number that is too short");
  assert.ok(!(await n.addNumber(a.id, { countryCode: "91", phone: "9876543210", displayName: "R" })).ok, "a name that is too short");
  assert.equal(graphCalls.length, 0, "nothing reached Meta");

  graphReply = () => ({ ok: false, status: 400, code: 100, error: "HTTP 400 — 100 Phone number already registered" });
  const refused = await n.addNumber(a.id, { countryCode: "91", phone: "9876543210", displayName: "Ravi's Salon" });
  assert.ok(!refused.ok && /already registered/.test(refused.message));
  assert.equal((await automationRow(a.id)).numberStep, "none", "a refused number leaves nothing half-done");

  const id = PHONE_ID();
  graphReply = () => ({ ok: true, status: 200, json: { id } });
  assert.ok((await n.addNumber(a.id, { countryCode: "91", phone: "9876543211", displayName: "Ravi's Salon" })).ok);
  assert.ok(!(await n.addNumber(a.id, { countryCode: "91", phone: "9876543212", displayName: "Ravi's Salon" })).ok, "a second number on the same automation");
  graphReply = (r) => (r.path.endsWith("verify_code") ? { ok: false, status: 400, code: 136024, error: "HTTP 400 — 136024 Wrong code" } : { ok: true, status: 200, json: { success: true } });
  await n.requestCode(a.id, "VOICE");
  const wrong = await n.verifyAndRegister(a.id, "000000");
  assert.ok(!wrong.ok && /Wrong code/.test(wrong.message));
  assert.equal((await automationRow(a.id)).numberStep, "code_sent", "still waiting for the right code");
});

test("if registering fails after the code was accepted, it can be retried without a new code", async () => {
  const n = await import("../src/domain/whatsapp/numbers");
  await fakeGraph();
  const a = await plainAutomation();
  const id = PHONE_ID();
  graphReply = (r) => (r.path.endsWith("/register") ? { ok: false, status: 400, code: 133005, error: "HTTP 400 — 133005 Two-step verification PIN mismatch" } : r.path.endsWith("/phone_numbers") ? { ok: true, status: 200, json: { id } } : { ok: true, status: 200, json: { success: true } });
  await n.addNumber(a.id, { countryCode: "91", phone: "9876543213", displayName: "Ravi's Salon" });
  await n.requestCode(a.id, "SMS");
  const first = await n.verifyAndRegister(a.id, "123456");
  assert.ok(!first.ok && /PIN mismatch/.test(first.message));
  assert.equal((await automationRow(a.id)).numberStep, "verified");
  graphReply = () => ({ ok: true, status: 200, json: { success: true } });
  assert.ok((await n.registerNumber(a.id, "654321")).ok);
  assert.equal((graphCalls.at(-1)!.body as { pin: string }).pin, "654321", "uses the PIN the number already had");
  assert.equal((await automationRow(a.id)).numberStep, "registered");
});

test("Meta's display-name review is saved on the automation, from the webhook or a status check", async () => {
  const n = await import("../src/domain/whatsapp/numbers");
  await fakeGraph();
  const a = await plainAutomation();
  const id = PHONE_ID();
  graphReply = () => ({ ok: true, status: 200, json: { id } });
  await n.addNumber(a.id, { countryCode: "91", phone: "9876543214", displayName: "Ravi's Salon" });
  assert.equal(await n.applyNameUpdate({ displayPhone: "919876543214", decision: "APPROVED", name: "Ravi's Salon", reason: null }), "updated");
  assert.equal((await automationRow(a.id)).nameStatus, "approved");
  await n.applyNameUpdate({ displayPhone: "919876543214", decision: "REJECTED", name: "Ravi's Salon", reason: "NAME_FORMAT_UNACCEPTABLE" });
  assert.equal((await automationRow(a.id)).nameStatus, "rejected (NAME_FORMAT_UNACCEPTABLE)");
  assert.equal(await n.applyNameUpdate({ displayPhone: "910000000000", decision: "APPROVED", name: null, reason: null }), "ignored");

  graphReply = () => ({ ok: true, status: 200, json: { verified_name: "Ravi's Salon", name_status: "APPROVED", display_phone_number: "+91 98765 43214", status: "CONNECTED", quality_rating: "GREEN" } });
  const refreshed = await n.refreshNumber(a.id);
  assert.ok(refreshed.ok && refreshed.status.connection === "CONNECTED");
  assert.equal((await automationRow(a.id)).nameStatus, "approved");
  assert.deepEqual(graphCalls.at(-1)!.query, { fields: "verified_name,name_status,display_phone_number,status,quality_rating,code_verification_status" });
});

test("the signed webhook carries a display-name review to the right automation", async () => {
  const n = await import("../src/domain/whatsapp/numbers");
  const { NextRequest } = await import("next/server");
  await fakeGraph();
  const a = await plainAutomation();
  graphReply = () => ({ ok: true, status: 200, json: { id: PHONE_ID() } });
  await n.addNumber(a.id, { countryCode: "91", phone: "9876543215", displayName: "Ravi's Salon" });
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "phone_number_name_update", value: { display_phone_number: "919876543215", decision: "APPROVED", requested_verified_name: "Ravi's Salon", rejection_reason: null } }] }] });
  const res = await c.route.POST(new NextRequest("https://app.test/api/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": await c.sig.signBody(body, APP_SECRET) } }));
  assert.equal(res.status, 200);
  assert.equal((await automationRow(a.id)).nameStatus, "approved");
});

/* ───────────────────────── photos, voice notes, buttons, locations ───────────────────────── */

test("the webhook reduces buttons, locations and media to the words and the file", async () => {
  const wrap = (m: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: "111111" }, messages: [{ from: "919876543210", id: "wamid.x", ...m }] } }] }] });
  const one = (m: Record<string, unknown>) => c.payload.parseInbound(wrap(m))[0];
  assert.equal(one({ type: "button", button: { text: "Yes, book it", payload: "p" } }).text, "Yes, book it");
  assert.equal(one({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "1", title: "Haircut" } } }).text, "Haircut");
  assert.equal(one({ type: "interactive", interactive: { type: "list_reply", list_reply: { id: "2", title: "Evening" } } }).text, "Evening");
  assert.match(one({ type: "location", location: { latitude: 12.97, longitude: 77.59, name: "Home", address: "MG Road" } }).text ?? "", /\[Shared a location\] Home, MG Road \(12\.97000, 77\.59000\)/);
  assert.deepEqual(one({ type: "audio", audio: { id: "999000111", mime_type: "audio/ogg; codecs=opus", voice: true } }).media, { id: "999000111", mime: "audio/ogg; codecs=opus", voice: true });
  const photo = one({ type: "image", image: { id: "888000111", mime_type: "image/jpeg", caption: "this one" } });
  assert.deepEqual([photo.text, photo.media?.id], ["this one", "888000111"]);
});

test("a voice note is transcribed and the agent answers what was said", async () => {
  const a = await makeAutomation("live");
  const m = scripted([reply("Yes, we have a slot on Monday.")]);
  const fetched: string[] = [];
  const out = await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "audio", text: null, media: { id: "999000111", mime: "audio/ogg", voice: true } }), {
    ...deps(m.llm),
    fetchMedia: async (id, kind) => (fetched.push(`${kind}:${id}`), { ok: true as const, bytes: new Uint8Array([1, 2, 3]), mime: "audio/ogg" }),
    understand: async ({ kind, mime, bytes }) => (assert.deepEqual([kind, mime, bytes.length], ["audio", "audio/ogg", 3]), "Do you have a slot on Monday?"),
  });
  assert.equal(out.status, "accepted");
  assert.deepEqual(fetched, ["audio:999000111"]);
  assert.match(m.asked[0].prompt, /\[Voice message\] Do you have a slot on Monday\?/);
  assert.deepEqual(sent.map((s) => s.body), ["Yes, we have a slot on Monday."]);
  const rows = await messagesOf(a.organizationId);
  assert.equal(rows[0].content, "[Voice message] Do you have a slot on Monday?");
});

test("a photo with a caption keeps the caption next to what the photo shows", async () => {
  const a = await makeAutomation("live");
  const m = scripted([reply("That looks like a chipped nail.")]);
  await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "image", text: "can you fix this?", media: { id: "888000111", mime: "image/jpeg", voice: false } }), {
    ...deps(m.llm),
    fetchMedia: async () => ({ ok: true as const, bytes: new Uint8Array([9]), mime: "image/jpeg" }),
    understand: async () => "A hand with a chipped nail.",
  });
  assert.match(m.asked[0].prompt, /\[Photo\] A hand with a chipped nail\. Caption: can you fix this\?/);
});

test("a file that is too large, can't be opened or can't be made out gets a polite 'please type', and no agent call", async () => {
  const a = await makeAutomation("live");
  const m = scripted([]);
  const base = msg(a.phoneNumberId, { type: "audio", text: null, media: { id: "999000111", mime: "audio/ogg", voice: true } });
  const big = await c.inbound.handleInboundMessage({ ...base, messageId: "wamid.big" }, { ...deps(m.llm), fetchMedia: async () => ({ ok: false as const, reason: "too_large" as const }) });
  const gone = await c.inbound.handleInboundMessage({ ...base, messageId: "wamid.gone" }, { ...deps(m.llm), fetchMedia: async () => ({ ok: false as const, reason: "unavailable" as const }) });
  const unclear = await c.inbound.handleInboundMessage({ ...base, messageId: "wamid.unclear" }, { ...deps(m.llm), fetchMedia: async () => ({ ok: true as const, bytes: new Uint8Array([1]), mime: "audio/ogg" }), understand: async () => null });
  const broke = await c.inbound.handleInboundMessage({ ...base, messageId: "wamid.broke" }, { ...deps(m.llm), fetchMedia: async () => ({ ok: true as const, bytes: new Uint8Array([1]), mime: "audio/ogg" }), understand: async () => { throw new Error("allowance used up"); } });
  assert.deepEqual([big.status, gone.status, unclear.status, broke.status], ["unsupported", "unsupported", "unsupported", "unsupported"]);
  assert.match(sent[0].body, /too large/);
  assert.match(sent[1].body, /couldn't open/);
  assert.match(sent[2].body, /couldn't make that out/);
  assert.match(sent[3].body, /can't listen to voice notes/);
  assert.equal(m.calls(), 0);
});

test("a reaction is never answered, and a video or document with no caption gets the 'please type' reply", async () => {
  const a = await makeAutomation("live");
  const m = scripted([]);
  assert.equal((await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "reaction", text: null }), deps(m.llm))).status, "ignored");
  assert.equal(sent.length, 0);
  assert.equal((await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "video", text: null, media: { id: "777000111", mime: "video/mp4", voice: false } }), deps(m.llm))).status, "unsupported");
  assert.match(sent[0].body, /type your message/);
  assert.equal(m.calls(), 0);
  // …but a document with a caption is read through its caption.
  const m2 = scripted([reply("Got it.")]);
  assert.equal((await c.inbound.handleInboundMessage(msg(a.phoneNumberId, { type: "document", text: "here is my booking reference A1B2C3", media: { id: "666000111", mime: "application/pdf", voice: false } }), deps(m2.llm))).status, "accepted");
  assert.match(m2.asked[0].prompt, /booking reference A1B2C3/);
});

test("the model is given the file as an inline media block Gemini understands, with no tools bound", async () => {
  const { mediaMessage } = await import("../src/domain/whatsapp/media-understanding");
  const converterPath = "../node_modules/@langchain/google/dist/converters/generate_content/messages.js";
  const { convertMessagesToGeminiContents } = (await import(converterPath)) as { convertMessagesToGeminiContents: (m: unknown[]) => { parts: unknown[] }[] };
  const contents = convertMessagesToGeminiContents([mediaMessage("audio", "audio/ogg", new Uint8Array([1, 2, 3]))]);
  const parts = contents[0].parts as { text?: string; inlineData?: { mimeType: string; data: string } }[];
  assert.match(parts[0].text ?? "", /Transcribe/);
  assert.deepEqual(parts[1].inlineData, { mimeType: "audio/ogg", data: "AQID" });
  const img = convertMessagesToGeminiContents([mediaMessage("image", "image/jpeg", new Uint8Array([255]))]);
  assert.equal((img[0].parts as { inlineData?: { mimeType: string } }[])[1].inlineData?.mimeType, "image/jpeg");
});

test("downloading media refuses anything over the cap, before and after the download", async () => {
  const { realMediaFetcher, MEDIA_MAX_BYTES } = await import("../src/lib/whatsapp/media");
  await fakeGraph();
  process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
  const { env } = await import("../src/lib/env");
  (env as { WHATSAPP_ACCESS_TOKEN?: string }).WHATSAPP_ACCESS_TOKEN = "test-token";
  graphReply = () => ({ ok: true, status: 200, json: { url: "https://lookaside.example/file", mime_type: "audio/ogg", file_size: MEDIA_MAX_BYTES.audio + 1 } });
  assert.deepEqual(await realMediaFetcher("999000111", "audio"), { ok: false, reason: "too_large" });
  graphReply = () => ({ ok: false, status: 404, error: "HTTP 404" });
  assert.deepEqual(await realMediaFetcher("999000111", "audio"), { ok: false, reason: "unavailable" });
  assert.deepEqual(await realMediaFetcher("not-an-id", "audio"), { ok: false, reason: "unavailable" });
});
