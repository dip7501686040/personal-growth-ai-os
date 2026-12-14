import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuration, validateRegistry, agentDefinitionSchema, type AgentDefinition } from "../src/control-plane/schema";
import { loadAgentDefinitionsFromDisk } from "../src/control-plane/load";
import { renderRegistry } from "../scripts/build-agents";
import { AGENT_DEFINITIONS } from "../src/control-plane/agents/registry.generated";
import { listSellableAgents, subagentsOf, getSellableAgentBySlug } from "../src/control-plane/registry";

test("durations parse and reject junk", () => {
  assert.equal(parseDuration("30s"), 30);
  assert.equal(parseDuration("24h"), 86400);
  assert.equal(parseDuration("7d"), 604800);
  assert.throws(() => parseDuration("soon"));
});

test("the YAML files on disk are valid", () => {
  const defs = loadAgentDefinitionsFromDisk();
  assert.ok(defs.length >= 4);
});

test("registry.generated.ts is in sync with the YAML (run `pnpm agents:build`)", () => {
  const onDisk = loadAgentDefinitionsFromDisk();
  assert.deepEqual(JSON.parse(JSON.stringify(AGENT_DEFINITIONS)), JSON.parse(renderRegistry(onDisk).split("= ")[1].replace(/;\s*$/, "")));
});

test("only organization supervisors are sellable, and they expose their subagents", () => {
  const sellable = listSellableAgents().map((a) => a.id).sort();
  assert.deepEqual(sellable, ["booking_agent", "order_agent"]);
  assert.deepEqual(subagentsOf("booking_agent").map((a) => a.id), ["booking_scheduler"]);
  assert.equal(getSellableAgentBySlug("orders")?.id, "order_agent");
  assert.equal(getSellableAgentBySlug("booking-scheduler"), undefined);
});

const base: AgentDefinition = agentDefinitionSchema.parse({
  id: "a", name: "A", description: "d", version: 1, role: "supervisor", menu: "business", audience: "organization",
  instructions: "Test agent used only by the registry validation tests.", ui: { label: "A", slug: "a" }, model: { provider: "gemini", model: "m" },
  limits: { max_steps: 5, max_llm_calls: 2, timeout: "1m" },
});

test("validateRegistry catches bad references", () => {
  assert.deepEqual(validateRegistry([base]), []);
  const orphanSub = { ...base, id: "s", role: "subagent" as const };
  assert.match(validateRegistry([base, orphanSub]).join(), /not used by any supervisor/);
  const missing = { ...base, graph: { subagents: ["nope"], relay: "direct" as const } };
  assert.match(validateRegistry([missing]).join(), /unknown subagent/);
  const badHitl = { ...base, hitl: { ...base.hitl, require_approval_for: ["x"] } };
  assert.match(validateRegistry([badHitl]).join(), /hitl tool "x"/);
});

test("the schema rejects unknown keys and bad limits", () => {
  assert.throws(() => agentDefinitionSchema.parse({ ...base, surprise: 1 }));
  assert.throws(() => agentDefinitionSchema.parse({ ...base, limits: { ...base.limits, max_steps: 5000 } }));
  assert.throws(() => agentDefinitionSchema.parse({ ...base, hitl: { ...base.hitl, timeout: "400d" } }));
});
