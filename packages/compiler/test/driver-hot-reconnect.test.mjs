import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { InspectorGateway } from "../src/driver/inspector/gateway.ts";
import { HotConnection, HotImageState } from "../src/driver/watch/watch.ts";
import { devEmitContext } from "../src/driver/pipeline.ts";
import { compileSource } from "./support/front-end.mjs";
import { runningImage } from "./support/hot-image.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";

const base = 1n << 60n, next = base + 4096n;
const symbol = [Uint8Array.of(97), base + 1n];
function connect(g, epoch = 0) {
  const sent = [];
  const peer = { send: f => sent.push(f), close() { this.closed = true; } };
  const child = g.child(peer);
  child.message({ version: 1, type: "dev.hello", role: "hot", hotEpoch: epoch });
  const arena = (fields = {}) => child.message({ version: 1, type: "dev.hotArena", hotVersion: 2,
    page: 4096, base, next: base, size: 1 << 20, symbols: [symbol, [Uint8Array.of(98), next]], ...fields });
  return { peer, child, sent, arena };
}

async function live(t) {
  const g = await InspectorGateway.open(async () => ({ async close() {} }), 0, "", "", false, false);
  t.after(() => g.close());
  const a = connect(g);
  a.arena();
  const conn = await HotConnection.open(g.hot.channel(g.channel), "", () => ({
    defineAbsolute() {}, dispose() {}, beginBatch() {}, addObject() {}, lookup: () => base,
    seal: () => [{ address: base, size: 4096n, protection: 5, content: Uint8Array.of(1) }],
  }));
  return { g, a, conn };
}

test("bad arena, symbols or epoch leave A available for C and D", async t => {
  const { g, a, conn } = await live(t);
  const log = t.mock.method(g, "log");
  for (const fields of [{ size: 8192 }, { page: 8192 }, { symbols: [symbol, symbol] }, { hotEpoch: 1 }]) {
    const b = connect(g, fields.hotEpoch);
    b.arena(fields);
    await flush();
    assert.equal(b.peer.closed, true);
    assert.equal(g.channel.peer, a.peer);
    assert.equal(conn.arenaRemaining, 1 << 20);
  }
  assert.ok(log.mock.calls.filter(c => c.arguments[0] === "warn" && /hot reconnect refused: /.test(c.arguments[1])).length >= 3, "a refusal is said");
  const c = connect(g);
  c.arena();
  await flush();
  assert.equal(g.channel.peer, c.peer);
  a.child.closed();
  const patch = conn.commit(new Uint8Array(), "apply");
  await flush();
  assert.equal(c.sent.at(-1).event, "finished");
  c.child.message({ version: 1, type: "dev.hotReceipt", hotVersion: 2, status: 0, id: 1, hotEpoch: 1, next });
  assert.deepEqual(await patch, { applied: true });
  c.child.closed();
  const d = connect(g, 1);
  d.arena({ next });
  await flush();
  assert.equal(g.channel.peer, d.peer);
  assert.equal(d.sent.at(-1).type, "dev.run");
});

test("overlapping preparations publish only the latest candidate", async t => {
  const { g, a } = await live(t);
  const b = connect(g);
  await flush();
  assert.equal(g.channel.peer, a.peer);
  const c = connect(g);
  c.arena();
  await flush();
  assert.equal(b.peer.closed, true);
  assert.equal(b.sent.some(f => f.type === "dev.run"), false);
  assert.equal(g.channel.peer, c.peer);
});

for (const action of ["restart", "dispose", "disconnect"]) test(action + " cancels late publication", async t => {
  const { g, a, conn } = await live(t);
  const b = connect(g);
  b.arena();
  if (action === "restart") g.restart();
  else if (action === "dispose") conn.dispose();
  else b.child.closed();
  await flush();
  assert.equal(b.sent.some(f => f.type === "dev.run"), false);
  assert.equal(g.channel.peer, action === "restart" ? undefined : a.peer);
});

test("a restart during dev.run cannot commit a prepared channel into either owner", async t => {
  const { g, conn } = await live(t);
  const current = conn.channel;
  const b = connect(g);
  const send = b.peer.send;
  b.peer.send = frame => {
    send(frame);
    if (frame.type === "dev.run") g.restart();
  };
  b.arena({ next });
  await flush();
  assert.equal(b.sent.at(-1).type, "dev.run");
  assert.equal(g.channel.peer, undefined);
  assert.equal(conn.channel, current);
  assert.equal(conn.arenaRemaining, 1 << 20);
});

test("consumed pages without a new epoch cannot be retried", async t => {
  const { g, a, conn } = await live(t);
  const failed = assert.rejects(conn.commit(new Uint8Array(), "apply"), /incomplete or rejected/);
  await flush();
  a.child.closed();
  const b = connect(g);
  b.arena({ next });
  await failed;
  assert.equal(b.sent.some(f => f.type === "dev.hotBegin"), false);
});

for (const applied of [true, false]) test("lost ACK replays only untouched data, applied=" + applied, async t => {
  const { g, a, conn } = await live(t);
  const patch = conn.commit(new Uint8Array(), "apply");
  await flush();
  a.child.closed();
  const b = connect(g, Number(applied));
  b.arena({ next: applied ? next : base });
  await flush();
  assert.equal(b.sent.filter(f => f.type === "dev.hotBegin").length, applied ? 0 : 1);
  if (!applied) b.child.message({ version: 1, type: "dev.hotReceipt", hotVersion: 2, status: 0, id: 1, hotEpoch: 1, next });
  assert.deepEqual(await patch, { applied: true });
});

test("a resident mixed field reader permits a body edit but rejects moving its slot", async () => {
  const manifest = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", hot: true, abi: checkoutAbi };
  const program = (n, extra = "") => compileSource(`
    class A { ${extra} x: number = 1; }
    class B extends A { override x: 1 = 1; }
    function read(a: A) { return a.x; }
    function edit() { return ${n}; }
    console.log(read(new B()) + edit());`, { stdClosure: true });
  const old = await program(1);
  const known = runningImage(old, manifest);
  const image = new HotImageState(devEmitContext(old, manifest));
  image.inspectBodies(); // reads the whole image, for the looks at its state below
  const mod = image.modules.get("demo:main.ts");
  assert.ok([...mod.classes.values()].some(c => c.fields.some(f => f.name === "x" && f.mixed)));
  const reader = [...mod.instances.values()].find(i => i.inst.defKey.endsWith("#read"));
  assert.ok(reader);
  const body = devEmitContext(await program(2), manifest);
  const reused = new Set(body.view.initOrder.filter(k => k !== "demo:main.ts"));
  const plan = image.plan(body, reused, 1, known);
  assert.equal(plan.restart, undefined);
  plan.accept();
  assert.ok([...image.modules.get("demo:main.ts").instances.values()].includes(reader));
  assert.equal(image.plan(devEmitContext(await program(2, "y = 0;"), manifest), reused, 2, known).issue.code, "fields");
});
