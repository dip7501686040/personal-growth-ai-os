import { test } from "node:test";
import assert from "node:assert/strict";
import { SseHub, parseSseFrames } from "../src/execution-plane/graph/sse-hub";

async function readAll(res: Response): Promise<string> {
  return await res.text();
}

test("subscribers get published hints in order; `done` closes the stream", async () => {
  const hub = new SseHub();
  const a = hub.subscribe();
  const b = hub.subscribe();
  assert.equal(hub.size, 2);
  hub.publish({ type: "status", text: "Checking availability…" });
  hub.publish({ type: "sync" });
  hub.publish({ type: "done" });
  assert.equal(hub.size, 0);
  for (const res of [a, b]) {
    assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.deepEqual(parseSseFrames(await readAll(res)), [{ type: "status", text: "Checking availability…" }, { type: "sync" }, { type: "done" }]);
  }
});

test("a client that leaves is dropped, and publishing to nobody is fine", async () => {
  const hub = new SseHub();
  const ctrl = new AbortController();
  const res = hub.subscribe(ctrl.signal);
  const other = hub.subscribe();
  ctrl.abort();
  assert.equal(hub.size, 1);
  assert.equal(await readAll(res), ": connected\n\n");
  hub.publish({ type: "sync" });
  assert.deepEqual(parseSseFrames(await (async () => { hub.publish({ type: "done" }); return readAll(other); })()), [{ type: "sync" }, { type: "done" }]);
  assert.doesNotThrow(() => hub.publish({ type: "sync" }));
});

test("a conversation holds at most three streams; a fourth is turned away", async () => {
  const hub = new SseHub();
  const open = [hub.subscribe(), hub.subscribe(), hub.subscribe()];
  assert.equal(hub.size, 3);
  const fourth = hub.subscribe();
  assert.equal(fourth.status, 429);
  assert.equal(hub.size, 3);
  hub.publish({ type: "done" });
  assert.equal(hub.size, 0);
  assert.equal(open.length, 3);
});
