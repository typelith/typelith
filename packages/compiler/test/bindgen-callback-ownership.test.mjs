// BE-7.5 (B80.7): a callback belongs to the native side only once a request carries it there, and only the native side
// drops it. A request that fails while its arguments are encoded must therefore leave none registered. Runs generated
// modules against the shared CallbackRegistry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CallbackRegistry, TableBridgeTransport, deliverEvent, errorReply, reply } from "../../bindgen-runtime/src/bridge.ts";
import { reachable } from "../src/bindgen/closure.ts";
import { emitTs } from "../src/bindgen/emit-ts.ts";
import { asTs, writeRuntime } from "../../../tests/bindgen/probes.mjs";
import { parseIr } from "../src/bindgen/ir.ts";
import * as B from "../src/bindgen/bincode-le.ts";

const LITH = resolve(import.meta.dirname, "../../..");
const listener = { callback: { params: [{ name: "n", type: "i32" }], returns: "void", mode: "native-sync" } };
const IR = { version: 1, platform: "loopback", module: "own", decls: [
  { kind: "class", name: "Thing", methods: [{ name: "touch" }] },
  { kind: "function", name: "watch", params: [{ name: "f", type: listener }, { name: "target", type: { ref: "Thing" } }], returns: "void" },
  { kind: "function", name: "watchLater", async: true, params: [{ name: "f", type: listener }, { name: "g", type: listener }, { name: "target", type: { ref: "Thing" } }], returns: "void" },
  { kind: "function", name: "configure", params: [{ name: "f", type: listener }, { name: "label", type: "string" }, { name: "g", type: listener }], returns: "void" },
] };
const ROOTS = ["Thing", "watch", "watchLater", "configure"];

/** The generated module over a transport that keeps a registry; `reshape` edits the generated text, `shared` runs it on the package. */
async function load(reshape = (text) => text, { ir = IR, roots = ROOTS, shared = false, bridge = false } = {}) {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-callbacks-"));
  const root = tmp.path;
  writeRuntime(root);
  const text = reshape(emitTs(reachable(parseIr(ir), roots), roots, shared));
  writeFileSync(join(root, "own.gen.ts"), asTs(text)
    .replace(/from "@typelith\/bindgen-runtime(?:\/([a-z-]+))?"/g, (_, sub) => `from "${pathToFileURL(join(LITH, "packages/bindgen-runtime/src", (sub ?? "index") + ".ts")).href}"`));
  const m = await import(pathToFileURL(join(root, "own.gen.ts")).href);
  if (bridge) {
    let deliver;
    const native = { load() {}, call: () => Uint8Array.of(0), release() {}, listen: (f) => { deliver = f; return { close() {} }; } };
    m.installTransport(new TableBridgeTransport(native, [], String, "probe"));
    return { m: { ...m, deliver: (e) => deliver(e) } };
  }
  const registry = new CallbackRegistry();
  const sent = [];
  const state = { registry, sent, status: 0, onCall: undefined };
  const answer = (method, request) => {
    sent.push(method);
    state.onCall?.(method, request);
    if (state.status === 0) return { bytes: Uint8Array.of(0), attachments: [] };
    const w = new B.Writer();
    B.writeU8(w, 1); B.writeStr(w, "INTERNAL"); B.writeStr(w, "refused by the platform");
    return { bytes: w.finish(), attachments: [] };
  };
  m.installTransport({
    callback: (_mode, invoke) => registry.add(invoke),
    call: answer,
    callAsync: async (method, request) => answer(method, request),
    execBatch: async (program, attachments, main) => { state.batch = { attachments: [...attachments], main }; return answer("batch", program); },
    release: async () => {},
  });
  return { m, state };
}
async function closedThing(m) {
  const t = new m.Thing(1n);
  await t.close();
  return t;
}
const CLOSED = /the native object is closed/;

test("an argument that fails to encode after a callback leaves no callback registered and sends nothing", async () => {
  const { m, state } = await load();
  const closed = await closedThing(m);
  assert.throws(() => m.watch(() => {}, closed), CLOSED);
  assert.equal(state.registry.size, 0, "one callback, then the failure");
  await assert.rejects(m.watchLater(() => {}, () => {}, closed), CLOSED);
  assert.equal(state.registry.size, 0, "two callbacks, then the failure");
  assert.deepEqual(state.sent, []);
});

test("a batch operation that fails to encode leaves none either, nor does a batch that never runs", async () => {
  const { m, state } = await load();
  const closed = await closedThing(m);
  const batch = new m.OwnBatch();
  assert.throws(() => batch.watch(() => {}, closed), CLOSED);
  assert.equal(state.registry.size, 0);
  new m.OwnBatch().watch(() => {}, new m.Thing(1n));
  assert.equal(state.registry.size, 0);
});

test("a sent callback is registered before the call, under the id the request carries", async () => {
  const { m, state } = await load();
  const thing = new m.Thing(7n);
  const seen = [];
  const args = new B.Writer();
  B.writeI32(args, 42);
  // the native side answers a native-sync callback before the call returns
  state.onCall = (_method, request) => {
    const r = new B.Reader(request);
    state.registry.get(B.readU64(r))(args.bytes.slice(0, 4), []);
    assert.equal(B.readU8(r), 0);
    assert.equal(B.readU64(r), 7n, "what follows the id is untouched");
    r.end();
  };
  m.watch((n) => { seen.push(n); }, thing);
  assert.deepEqual(seen, [42]);
  assert.equal(state.registry.size, 1);
  // each of several callbacks keeps its own id, in a buffer that is replaced while writing
  const label = "x".repeat(5000), ids = [];
  state.onCall = (_method, request) => {
    const r = new B.Reader(request);
    ids.push(B.readU64(r));
    assert.equal(B.readStr(r), label);
    ids.push(B.readU64(r));
    r.end();
    for (const id of ids) state.registry.get(id)(args.bytes.slice(0, 4), []);
  };
  const called = [];
  m.configure(() => { called.push("f"); }, label, () => { called.push("g"); });
  assert.deepEqual(called, ["f", "g"]);
  assert.notEqual(ids[0], ids[1]);
  // a batch registers when it runs
  state.onCall = undefined;
  const before = state.registry.size;
  const batch = new m.OwnBatch();
  batch.watch(() => {}, thing);
  await batch.run();
  assert.equal(state.registry.size, before + 1);
});

test("a call the platform answers with an error has been delivered: the callback stays until the native side drops it", async () => {
  const { m, state } = await load();
  state.status = 1;
  assert.throws(() => m.watch(() => {}, new m.Thing(1n)), /refused by the platform/);
  assert.equal(state.registry.size, 1);
});

test("a module generated before the fix still runs, and still leaks until it is regenerated", async () => {
  // It registers inside the argument expression, `writeU64($w, $transport().callback(…))`: the runtime is told neither which
  // request the callback is for nor that encoding stopped.
  const { m, state } = await load((text) => {
    const old = text.replaceAll("$b.writeLate($w, () => $transport().callback(", "$b.writeU64($w, $transport().callback(");
    assert.notEqual(old, text);
    return old;
  });
  m.watch(() => {}, new m.Thing(1n));
  assert.equal(state.registry.size, 1);
  assert.throws(() => m.watch(() => {}, { get handle() { throw new Error("the native object is closed"); } }), CLOSED);
  assert.equal(state.registry.size, 2, "NOT fixed for old generated code");
});

const PARTS = { ir: { version: 1, platform: "loopback", module: "own", decls: [
  { kind: "class", name: "Thing", methods: [{ name: "touch" }] },
  { kind: "function", name: "add", params: [{ name: "n", type: "i32" }, { name: "data", type: "attachment" }], returns: "void" },
  { kind: "function", name: "put", thread: "main", async: true, params: [{ name: "data", type: "attachment" }, { name: "f", type: listener }, { name: "target", type: { ref: "Thing" } }], returns: "void" },
  { kind: "function", name: "nested", params: [{ name: "rows", type: { array: { array: "i64" } } }], returns: "void" },
] }, roots: ["Thing", "add", "put", "nested"] };
for (const shared of [false, true]) test(`a batch keeps no part of an operation that failed to encode (${shared ? "shared" : "vendored"} runtime)`, async () => {
  const { m, state } = await load(undefined, { ...PARTS, shared });
  const closed = await closedThing(m);
  const [a, b, lost] = [Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(9)];
  const program = async (record) => {
    const batch = new m.OwnBatch();
    let request;
    state.onCall = (_method, bytes) => { request = bytes.slice(); };
    record(batch);
    await batch.run();
    return { request, ...state.batch, registered: state.registry.size };
  };
  const whole = await program((batch) => { batch.add(1, a); batch.add(2, b); });
  assert.deepEqual([whole.attachments, whole.main, whole.registered], [[a, b], false, 0]);
  const fails = (batch) => assert.throws(() => batch.put(lost, () => {}, closed), CLOSED);
  // first, between two whole operations, and last: `run` follows the failure
  for (const [where, record] of [
    ["first", (batch) => { fails(batch); batch.add(1, a); batch.add(2, b); }],
    ["between", (batch) => { batch.add(1, a); fails(batch); fails(batch); batch.add(2, b); }],
    ["last", (batch) => { batch.add(1, a); batch.add(2, b); fails(batch); }],
  ]) assert.deepEqual(await program(record), whole, where);
  // the nesting depth of a failed value does not add up over operations (MAX_DEPTH = 64)
  assert.deepEqual(await program((batch) => {
    for (let i = 0; i < 70; i++) assert.throws(() => batch.nested([[1n, "no bigint"]]), SyntaxError);
    batch.add(1, a);
    batch.nested([[]]);
  }), await program((batch) => { batch.add(1, a); batch.nested([[]]); }));
  // a whole main-thread operation still makes the batch run there, with its callback and attachment
  const main = await program((batch) => { fails(batch); batch.put(b, () => {}, new m.Thing(1n)); });
  assert.deepEqual([main.attachments, main.main, main.registered], [[b], true, 1]);
});

test("a failing event handler of a table bridge (JNI, WinRT) is reported once, thrown or rejected; later events still arrive", async () => {
  const event = { callback: { params: [{ name: "n", type: "i32" }], returns: "void", mode: "deferred" } };
  const later = { callback: { params: [{ name: "n", type: "i32" }], returns: "void", mode: "async" } };
  const ir = { version: 1, platform: "loopback", module: "own", decls: [
    { kind: "function", name: "on", params: [{ name: "f", type: event }], returns: "void" },
    { kind: "function", name: "onLater", params: [{ name: "f", type: later }], returns: "void" }] };
  const { m } = await load(undefined, { ir, roots: ["on", "onLater"], bridge: true });
  const seen = [], reported = [], error = console.error;
  const n = new B.Writer();
  B.writeI32(n, 7);
  const args = n.finish();
  m.on((x) => { seen.push(x); if (seen.length === 1) throw new Error("thrown \u00e9"); });
  m.onLater(async (x) => { seen.push(x); throw new TypeError("rejected"); });
  console.error = (...a) => reported.push(a.map(String).join(" "));
  try {
    m.deliver({ id: 1n, args, dropped: false });
    m.deliver({ id: 2n, args, dropped: false });
    const failure = errorReply("E", "\uFEFFx");
    deliverEvent("probe", () => reply(failure), args);
    deliverEvent("probe", () => reply(Uint8Array.of(...failure, 0)), args);
    m.deliver({ id: 1n, args, dropped: false });
    m.deliver({ id: 1n, args: args.slice(0, 2), dropped: false }); // arguments the reader refuses
    await new Promise((r) => setTimeout(r, 0));
  } finally { console.error = error; }
  assert.deepEqual(seen, [7, 7, 7]);
  assert.equal(reported.length, 5, reported.join("\n"));
  assert.ok(reported.includes("probe callback failed: E: \uFEFFx"), reported.join("\n"));
  assert.ok(reported.includes("probe callback failed: RangeError: bincode: trailing bytes"), reported.join("\n"));
  assert.ok(reported.includes("probe callback failed: INTERNAL: thrown \u00e9") && reported.includes("probe callback failed: INTERNAL: rejected"), reported.join("\n"));
});

test("multiple TableBridgeTransports sharing one NativeDispatcher multiplex one listener without colliding on callback IDs", () => {
  let deliver = null;
  let opens = 0;
  let closes = 0;
  const native = {
    load() {},
    call: () => Uint8Array.of(0),
    callAsync: async () => Uint8Array.of(0),
    batch: async () => Uint8Array.of(0),
    release() {},
    listen(fn) {
      opens++;
      deliver = fn;
      return { close() { closes++; deliver = null; } };
    },
  };
  const t1 = new TableBridgeTransport(native, [], String, "t1");
  const t2 = new TableBridgeTransport(native, [], String, "t2");
  const log = [];
  const id1 = t1.callback("deferred", (args) => { log.push(["t1", args[0]]); return reply(Uint8Array.of(0)); });
  const id2 = t2.callback("deferred", (args) => { log.push(["t2", args[0]]); return reply(Uint8Array.of(0)); });
  assert.equal(opens, 1, "shared native listener opened once");
  assert.notEqual(id1, id2, "callback IDs never collide across transports on the same native bridge");
  assert.deepEqual([t1.liveCallbacks, t2.liveCallbacks], [1, 1]);

  deliver({ id: id1, args: Uint8Array.of(11), dropped: false });
  deliver({ id: id2, args: Uint8Array.of(22), dropped: false });
  assert.deepEqual(log, [["t1", 11], ["t2", 22]]);

  deliver({ id: id1, args: new Uint8Array(0), dropped: true });
  assert.deepEqual([t1.liveCallbacks, t2.liveCallbacks, closes], [0, 1, 0]);

  deliver({ id: id2, args: new Uint8Array(0), dropped: true });
  assert.deepEqual([t1.liveCallbacks, t2.liveCallbacks, closes], [0, 0, 1]);
});
