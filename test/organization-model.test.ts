import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { setupTestDb } from "./helpers/db";

// getOrganizationModel: the ladder, the daily-quota check, fallbacks and the usage ledger, with fake chat models.
const USER = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
let c: Awaited<ReturnType<typeof setup>>;
async function setup() {
  process.env.GEMINI_API_KEY = "test-key"; // never used: the factory below builds fakes
  const { pg, db, schema } = await setupTestDb();
  await pg.exec(`insert into auth.users(id, email) values ('${USER}', 'owner@example.com') on conflict do nothing`);
  const cm = await import("../src/lib/llm/chat-model");
  const meter = await import("../src/domain/usage/meter");
  const organizationsSvc = await import("../src/domain/organizations/service");
  const organization = await organizationsSvc.createOrganization({ name: "Ledger Organization" });
  return { pg, db, schema, cm, meter, organization };
}
before(async () => { c = await setup(); });
after(async () => { await c.pg.close(); });

/** A chat model that answers with fixed text (and callbacks fire as for a real one), or throws. */
class FakeChat extends BaseChatModel {
  constructor(readonly label: string, callbacks: BaseCallbackHandler[], readonly fail = false) { super({ callbacks }); }
  _llmType() { return "fake"; }
  bindTools() { return this; }
  async _generate(): Promise<ChatResult> {
    if (this.fail) throw Object.assign(new Error("429 quota"), { status: 429 });
    const message = new AIMessage({ content: this.label, usage_metadata: { input_tokens: 11, output_tokens: 3, total_tokens: 14 } });
    return { generations: [{ text: this.label, message }] };
  }
}

const tools: never[] = [];
const base = { userId: USER, agent: "booking_agent" as const, temperature: 0, tools };

test("the first rung answers, and the call lands in the usage ledger", async () => {
  const tried: string[] = [];
  const model = await c.cm.getOrganizationModel({
    ...base,
    factory: (choice, o) => { tried.push(`${choice.provider}/${choice.model}`); return new FakeChat(choice.model, o.callbacks); },
  });
  const out = await model.invoke([new HumanMessage("hi")]);
  assert.equal(out.content, tried[0].split("/")[1]);
  const rows = await c.db.select().from(c.schema.aiUsage);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].inputTokens, 11);
  assert.equal(rows[0].outputTokens, 3);
  assert.equal(rows[0].agentName, "booking_agent");
});

test("a failing rung falls back to the next one", async () => {
  let n = 0;
  const model = await c.cm.getOrganizationModel({
    ...base,
    factory: (choice, o) => (n++ === 0 ? new FakeChat(`first:${choice.model}`, o.callbacks, true) : new FakeChat(`next:${choice.model}`, o.callbacks)),
  });
  assert.ok(n >= 2, "the ladder has a second rung");
  const out = await model.invoke([new HumanMessage("hi")]);
  assert.match(String(out.content), /^next:/);
  const rows = await c.db.select().from(c.schema.aiUsage);
  assert.equal(rows.length, 2); // the first test's call and this fallback's answer; the failed call bills nothing
});

test("with no usable provider it says so instead of calling anything", async () => {
  await assert.rejects(c.cm.getOrganizationModel({ ...base, factory: () => null }), /No AI provider is available/);
});

test("an organization's calls are attributed to it in the ledger and its counters; fallbacks are counted", async () => {
  let n = 0;
  const model = await c.cm.getOrganizationModel({
    ...base,
    organizationId: c.organization.id,
    factory: (choice, o) => (n++ === 0 ? new FakeChat(`first:${choice.model}`, o.callbacks, true) : new FakeChat(`next:${choice.model}`, o.callbacks)),
  });
  await model.invoke([new HumanMessage("hi")]);
  const rows = await c.db.select().from(c.schema.aiUsage);
  assert.equal(rows.filter((r) => r.organizationId === c.organization.id).length, 1);
  const today = await c.meter.usageToday(c.organization.id);
  assert.deepEqual([today.ai_calls, today.input_tokens, today.output_tokens, today.model_fallbacks], [1, 11, 3, 1]);
});
