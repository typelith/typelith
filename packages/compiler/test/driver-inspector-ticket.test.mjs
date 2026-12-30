import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { InspectorGateway } from "../src/driver/inspector/gateway.ts";

async function setup(t, thread = 0) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const g = await InspectorGateway.open(async () => ({ async close() {} }), 0, "", "", false, false);
  t.after(() => g.close());
  const commands = [], replies = [];
  const peer = { send: p => commands.push(p), close() {} };
  const target = g.child(peer);
  target.message({ version: 1, type: "dev.hello", role: "isolate", thread, hotEpoch: 0, name: "test", url: "" });
  const client = g.client("/page", { send: p => replies.push(JSON.parse(p)), close() {} });
  const ask = (id, method, params = {}, sessionId) => client.message(JSON.stringify({ id, method, params, sessionId }));
  const reply = ({ id, owner }, result) => target.message({ version: 1, type: "dev.reply", id, owner, result });
  return { g, commands, replies, ask, reply, target, client, peer };
}

test("silent frameStatus polls expire independently and late replies cannot consume a later ticket", async t => {
  const { g, ask, reply, commands, replies } = await setup(t);
  for (let id = 1; id <= 4; id++) {
    ask(id, "Lith.getStatus");
    assert.equal(commands.at(-1).method, "Lith.frameStatus");
    t.mock.timers.tick(999);
    assert.equal(g.pending.size, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(replies.at(-1).result.cursor.source, "none");
    assert.equal(g.pending.size, 0);
  }
  ask(5, "Lith.getStatus");
  reply(commands.at(-2), { cursor: { x: 1 } });
  assert.equal(g.pending.size, 1);
  reply(commands.at(-1), { cursor: { x: 2 } });
  await flush();
  assert.equal(replies[4].result.cursor.x, 2);
  assert.equal(g.pending.size, 0);
});

for (const method of ["Runtime.getHeapUsage", "Lith.frameStatus"]) {
  test(method + " cleans up synchronous command failure", async t => {
    const { g, ask, peer, replies } = await setup(t);
    peer.send = () => { throw new Error("send failed"); };
    ask(1, method);
    await flush();
    assert.equal(g.pending.size, 0);
    assert.equal(replies[0].id, 1);
    assert.match(replies[0].error.message, /send failed/);
  });

  test(method + " expires once even if target and client close", async t => {
    const { g, ask, target, client, replies } = await setup(t);
    ask(1, method);
    assert.equal(g.pending.size, 1);
    t.mock.timers.tick(30000);
    await flush();
    assert.equal(g.pending.size, 0);
    target.closed();
    client.closed();
    assert.equal(replies.length, 1);
    assert.match(replies[0].error.message, /timed out/);
  });
}

test("detach retires worker tickets before late replies and disconnects", async t => {
  const { g, ask, commands, replies, target, client, reply } = await setup(t, 7);
  ask(1, "Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  const { sessionId } = replies.find(r => r.method === "Target.attachedToTarget").params;
  ask(2, "Runtime.getHeapUsage", {}, sessionId);
  const cmd = commands.at(-1);
  assert.equal(g.pending.size, 1);
  ask(3, "Target.detachFromTarget", { sessionId });
  assert.equal(g.pending.size, 0);
  reply(cmd, {});
  client.closed();
  target.closed();
  t.mock.timers.tick(30000);
  assert.equal(replies.filter(r => r.id === 2).length, 1);
  assert.ok(replies.find(r => r.id === 2).error);
});

test("overlapping status requests keep separate deadlines and release on client close", async t => {
  const { g, ask, commands, replies, reply, client, target } = await setup(t);
  ask(1, "Lith.getStatus");
  t.mock.timers.tick(500);
  ask(2, "Lith.getStatus");
  const second = commands.at(-1);
  assert.equal(g.pending.size, 2);
  t.mock.timers.tick(500);
  await flush();
  assert.equal(g.pending.size, 1);
  reply(second, { cursor: { x: 42 } });
  await flush();
  assert.equal(replies[0].result.cursor.source, "none");
  assert.equal(replies[1].result.cursor.x, 42);
  ask(3, "Lith.frameStatus");
  const last = commands.at(-1);
  client.closed();
  assert.equal(g.pending.size, 0);
  reply(last, {});
  target.closed();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(replies.length, 2);
});

/** A heap snapshot in progress: `chunk` delivers the next 4 bytes, `end` the finished event and the reply. */
async function snapshot(t) {
  const env = await setup(t);
  env.ask(1, "HeapProfiler.takeHeapSnapshot");
  const { id, owner } = env.commands.at(-1);
  const stream = fields => env.target.message({ version: 1, type: "dev.stream", kind: "heapSnapshot", id, owner, ...fields });
  let offset = 0;
  const chunk = () => { stream({ event: "chunk", offset, data: new TextEncoder().encode("data") }); offset += 4; };
  const end = () => { stream({ event: "finished", bytes: offset }); env.reply({ id, owner }, {}); };
  return { ...env, chunk, end, answers: () => env.replies.filter(r => r.id === 1) };
}

test("a stream that keeps sending outlives the request deadline", async t => {
  const { g, chunk, end, answers, replies } = await snapshot(t);
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(29_999);
    chunk();
  }
  assert.equal(g.pending.size, 1);
  end();
  assert.equal(g.pending.size, 0);
  t.mock.timers.tick(30_000);
  assert.deepEqual(answers().map(r => r.result), [{}]);
  assert.equal(replies.filter(r => r.method === "HeapProfiler.addHeapSnapshotChunk").map(r => r.params.chunk).join(""), "data".repeat(4));
});

test("a stalled stream expires once and drops what arrives later", async t => {
  const { g, chunk, end, answers } = await snapshot(t);
  t.mock.timers.tick(20_000);
  chunk();
  t.mock.timers.tick(29_999);
  assert.equal(g.pending.size, 1);
  t.mock.timers.tick(1);
  assert.equal(g.pending.size, 0);
  chunk();
  end();
  t.mock.timers.tick(30_000);
  assert.equal(answers().length, 1);
  assert.match(answers()[0].error.message, /timed out/);
});

test("Lith.osMeasure may take its own duration plus the normal limit", async t => {
  const { g, ask, commands, replies, target } = await setup(t);
  ask(1, "Lith.osMeasure", { durationMs: 60_000 });
  const { id, owner } = commands.at(-1);
  t.mock.timers.tick(60_000);
  target.message({ version: 1, type: "dev.event", method: "Lith.osMeasured", owner, params: { id, result: { durationMs: 60_000 } } });
  assert.deepEqual(replies.find(r => r.id === 1).result, { durationMs: 60_000 });
  ask(2, "Lith.osMeasure", { durationMs: 60_000 });
  t.mock.timers.tick(89_999);
  assert.equal(g.pending.size, 1);
  t.mock.timers.tick(1);
  assert.equal(g.pending.size, 0);
  assert.match(replies.find(r => r.id === 2).error.message, /timed out/);
  // Longer than a timer can count: not an immediate timeout.
  ask(3, "Lith.osMeasure", { durationMs: 2 ** 31 });
  t.mock.timers.tick(30_000);
  assert.equal(g.pending.size, 1);
});

const HOUR = 3_600_000;
const unlimited = [
  ["Runtime.evaluate", { expression: "work()", throwOnSideEffect: false }],
  ["Debugger.evaluateOnCallFrame", { expression: "work()", callFrameId: "0", throwOnSideEffect: false }],
  ["Runtime.callFunctionOn", { functionDeclaration: "work", throwOnSideEffect: false }],
  ["HeapProfiler.takeHeapSnapshot", {}],
];
for (const [method, params] of unlimited) {
  test(method + " runs as long as the program needs", async t => {
    const { g, ask, commands, replies, reply } = await setup(t);
    ask(1, method, params);
    t.mock.timers.tick(HOUR);
    assert.equal(g.pending.size, 1);
    reply(commands.at(-1), { ok: true });
    assert.deepEqual(replies.filter(r => r.id === 1).map(r => r.result), [{ ok: true }]);
    assert.equal(g.pending.size, 0);
  });

  test(method + " still settles when the target exits or the client leaves", async t => {
    const { g, ask, replies, target, client } = await setup(t);
    ask(1, method, params);
    t.mock.timers.tick(HOUR);
    target.closed();
    assert.equal(g.pending.size, 0);
    assert.deepEqual(replies.filter(r => r.id === 1).map(r => r.error?.message), ["Target exited"]);
    const next = g.child({ send() {}, close() {} });
    next.message({ version: 1, type: "dev.hello", role: "isolate", thread: 0, hotEpoch: 0, name: "test", url: "" });
    ask(2, method, params);
    assert.equal(g.pending.size, 1);
    client.closed();
    assert.equal(g.pending.size, 0);
  });
}

test("a side-effect-free evaluation keeps the normal limit", async t => {
  const { g, ask } = await setup(t);
  ask(1, "Runtime.evaluate", { expression: "x", throwOnSideEffect: true });
  ask(2, "Runtime.evaluate", { expression: "x" });
  t.mock.timers.tick(30_000);
  assert.equal(g.pending.size, 0);
});

test("a slow first snapshot frame starts the silence limit", async t => {
  const { g, chunk, answers } = await snapshot(t);
  t.mock.timers.tick(HOUR);
  chunk();
  t.mock.timers.tick(29_999);
  assert.equal(g.pending.size, 1);
  t.mock.timers.tick(1);
  assert.equal(g.pending.size, 0);
  assert.match(answers()[0].error.message, /timed out/);
});

test("a pause that takes effect after its request timed out leaves both sides paused", async t => {
  const { g, ask, commands, replies, reply, target } = await setup(t);
  ask(1, "Debugger.pause");
  const pause = commands.at(-1);
  t.mock.timers.tick(30_000);
  assert.match(replies.find(r => r.id === 1).error.message, /timed out/);
  const state = () => g.targets.get(0).paused;
  assert.ok(!state());
  reply(pause, {});
  target.message({ version: 1, type: "dev.event", method: "Debugger.paused", owner: null, params: { callFrames: [], reason: "other" } });
  assert.equal(state(), true);
  assert.ok(replies.some(r => r.method === "Debugger.paused"));
  ask(2, "Debugger.resume");
  reply(commands.at(-1), {});
  target.message({ version: 1, type: "dev.event", method: "Debugger.resumed", owner: null, params: {} });
  assert.equal(state(), false);
  assert.equal(replies.filter(r => r.id === 1).length, 1);
});

test("a reply sent before the program exited is delivered when the exit is seen first", async t => {
  const { g, ask, reply, commands, replies, target } = await setup(t);
  ask(1, "Debugger.resume");
  let ended = false;
  // The process has exited; its connection has not been read to the end yet.
  const over = g.ended().then(() => { ended = true; });
  await flush();
  assert.equal(ended, false);
  reply(commands.at(-1), {});
  target.message({ version: 1, type: "dev.exit", code: 0 });
  target.message({ version: 1, type: "dev.close" });
  await over;
  assert.deepEqual(replies.filter(r => r.id === 1), [{ id: 1, result: {} }]);
});
