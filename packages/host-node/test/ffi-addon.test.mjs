// Exercise the actual std projector with Node values as the environment, including
// receiver/argv identity. No native loader is needed for these boundary checks.
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

const imports = new Map([
  ["../collections/weak.js", "export const {WeakMap}=globalThis"],
  ["../values/errors.js", "export const {Error,RangeError,TypeError}=globalThis"],
  ["../binary/buffer.js", "export const {ArrayBuffer,DataView,Uint32Array,Uint8Array}=globalThis, __TypedArray=Object.getPrototypeOf(Uint8Array)"],
  ["../collections/collections.js", "export const {Map}=globalThis"],
  ["../values/core.js", "export const __toNumber=Number"],
  ["../async/timers.js", "export const {queueMicrotask}=globalThis"],
  ["../async/promise.js", "export const __isPromise=v=>v instanceof Promise"],
  ["./dbus.js", "export {}"], // no part of the projector
  ["./jni.js", "export {}"],
  ["./objc.js", "export {}"],
  ["./wincom.js", "export {}"],
  ["./winrt.js", "export {}"],
  ["lith:internal:system", "export let ffiBind,ffiCallbackClose,ffiCallbackPointer,ffiClose,ffiOpen,ffiReadBytes,ffiReadString,ffiSymbol,ffiViewBytes"],
]);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    const source = imports.get(name);
    return source ? next("data:text/javascript," + encodeURIComponent(source), ctx) : next(name, ctx);
  },
});
const { __ffiEnvironment: environment, __ffiProject: project, __ffiShape: row } = await import("../../std/src/lith/ffi.ts");
hooks.deregister();

function binding(exports) {
  return environment(exports, Reflect.get,
    (fn, self, args, construct) => construct ? Reflect.construct(fn, args) : Reflect.apply(fn, self, args),
    Reflect.set, target => target);
}

test("Node-API projection preserves cycles, receiver, arguments, argc and callback identity", () => {
  const raw = {
    feed(...args) {
      assert.equal(this, raw);
      assert.equal(args[0], raw);
      return args.length;
    },
    visit(cb) { assert.equal(cb(raw), raw); },
  };
  raw.self = raw;
  const graph = [
    row("object", [0, 1, 4], ["self", "feed", "visit"], [0, 0, 0]),
    row("function", [2], [], []), row("call", [3, 0, 3], [], [0, 1]), row("number", [], [], []),
    row("function", [5], [], []), row("call", [8, 6], [], [0]),
    row("function", [7], [], []), row("call", [0, 0], [], [0]), row("void", [], [], []),
  ];
  const env = binding(raw);
  const addon = project(env, graph);
  assert.equal(project(env, graph), addon);
  assert.equal(addon.self, addon);
  assert.equal(addon.feed(addon), 1);
  assert.equal(addon.feed(addon, undefined), 2);
  addon.visit(v => { assert.equal(v, addon); return v; });
  assert.throws(() => addon.visit(() => { throw new Error("callback"); }), /callback/);
});

test("Promise projection validates nested results and preserves the rejection reason", async () => {
  const graph = [
    row("function", [1], [], []), row("call", [2], [], []), row("promise", [3], [], []),
    row("object", [4], ["answer"], [0]), row("number", [], [], []),
  ];
  const call = fn => project(binding(fn), graph)();
  assert.deepEqual(await call(async () => ({ answer: 42 })), { answer: 42 });
  await assert.rejects(call(async () => ({ answer: "bad" })), TypeError);
  const reason = new Error("failed");
  await assert.rejects(call(async () => { throw reason; }), err => err === reason);
  assert.throws(() => call(() => ({ then() {} })), TypeError);
});

test("constructor, static method, overloads, rest and byte windows", () => {
  class Box {
    constructor(bytes) { this.bytes = bytes; }
    static collect(...args) { return args.length; }
  }
  const graph = [
    row("function", [1, 2], ["collect"], [0]),
    row("function", [3, 4], [], []),
    row("new", [5, 6], [], [0]),
    row("call", [7, 8], [], [0]),
    row("call", [7, 7], [], [2]),
    row("object", [6], ["bytes"], [0]),
    row("Uint8Array", [], [], []), row("number", [], [], []), row("string", [], [], []),
  ];
  const ProjectedBox = project(binding(Box), graph);
  const bytes = new Uint8Array([0, 1, 2, 3]).subarray(1, 3);
  assert.equal(new ProjectedBox(bytes).bytes, bytes);
  assert.equal(ProjectedBox.collect("one"), 1);
  assert.equal(ProjectedBox.collect(1, 2, 3), 3);
  assert.throws(() => ProjectedBox.collect(false), TypeError);
});

test("instances sharing a prototype method pass the actual raw receiver", () => {
  class Counter {
    constructor(value) { this.value = value; }
    read() { return this.value; }
  }
  const graph = [
    row("object", [1, 1], ["left", "right"], [0, 0]),
    row("object", [2], ["read"], [0]), row("function", [3], [], []),
    row("call", [4], [], []), row("number", [], [], []),
  ];
  const addon = project(binding({ left: new Counter(1), right: new Counter(2) }), graph);
  assert.equal(addon.left.read, addon.right.read);
  assert.equal(addon.left.read(), 1);
  assert.equal(addon.right.read(), 2);
});
