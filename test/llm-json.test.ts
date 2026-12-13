import { test } from "node:test";
import assert from "node:assert/strict";
import { parseModelJson } from "../src/lib/llm/gemini";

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
