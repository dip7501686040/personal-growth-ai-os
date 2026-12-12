import { test, after } from "node:test";
import assert from "node:assert/strict";
import { parseModelJson } from "../src/lib/llm/gemini";
import { toGeminiSchema } from "../src/lib/llm/schema";
import { setupTestDb } from "./helpers/db";

test("parseModelJson recovers common model slips", () => {
  const obj = { kind: "reply", tool: "", args: {}, message: "Hi" };
  assert.deepEqual(parseModelJson(JSON.stringify(obj)), obj);
  assert.deepEqual(parseModelJson("```json\n" + JSON.stringify(obj) + "\n```"), obj);
  assert.deepEqual(parseModelJson("Sure! Here you go: " + JSON.stringify(obj) + " Hope that helps."), obj);
  // a raw newline and tab inside a string value
  assert.deepEqual(parseModelJson('{"kind":"reply","tool":"","args":{},"message":"line one\nline\ttwo"}'), { ...obj, message: "line one\nline\ttwo" });
  // escaped quotes survive the repair
  assert.deepEqual(parseModelJson('{"message":"say \\"hi\\"\nnow"}'), { message: 'say "hi"\nnow' });
  assert.throws(() => parseModelJson('{"kind":"reply","message":"cut off'));
  assert.throws(() => parseModelJson("no json here"));
});

test("the action schema takes args as an object (or the older args_json text)", async () => {
  const { pg } = await setupTestDb(); // sets the dummy env the runner module needs
  const { actionSchema } = await import("../src/execution-plane/graph/runner");
  after(() => pg.close());
  assert.ok(actionSchema.safeParse({ kind: "tool", tool: "list_services", args: {}, message: "" }).success);
  assert.ok(actionSchema.safeParse({ kind: "tool", tool: "check_availability", args: { service_id: "x", date: "2030-06-10" }, message: "" }).success);
  assert.ok(actionSchema.safeParse({ kind: "tool", tool: "list_services", args_json: "{}", message: "" }).success);
  const hint = JSON.stringify(toGeminiSchema(actionSchema));
  assert.match(hint, /"args"/);
});
