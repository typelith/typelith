// Exercise the actual adapter and wire encoder with the Lapis test compositor.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { registerHooks } from "node:module";
import { calls } from "../../../packages/lapis/test/host/native-double.mjs";

const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "lith:native:lapis"
      ? { shortCircuit: true, url: new URL("../../../packages/lapis/test/host/native-double.mjs", import.meta.url).href }
      : next(id, ctx);
  },
});
globalThis.AsyncLocalStorage = AsyncLocalStorage;
const { NativeHost } = await import("../../../packages/lapis/dist/host/native/adapter.js");
const { getNativeSession } = await import("../../../packages/lapis/dist/host/native/native.js");
const dom = await import("../../../packages/lapis/dist/host/native/session.js");
hooks.deregister();
const session = getNativeSession(), compositor = session.compositor;
const parent = dom.createElement(1), host = new NativeHost(parent);
const nodes = Array.from({ length: 1000 }, () => host.createElement("view"));
for (const node of nodes) dom.insert(parent, node, 0);
session.segments.flushMutations();
assert.deepEqual(compositor.row(parent).children, nodes);
const targets = session.observers.reduce((n, state) => n + (state.obs.size ?? state.obs.length), 0);
const flush = compositor.flushChunk.bind(compositor);
let packets = 0;
compositor.flushChunk = (...args) => { packets++; flush(...args); };
const start = calls.length;
for (const [i, node] of nodes.entries()) dom.setStyleValue(node, 1, 0, i);
session.segments.flushMutations();
assert.deepEqual(calls.slice(start), nodes.map((node, i) => ["style", node, 1, 0, i]));
console.log(JSON.stringify({ targets, packets }));
assert.deepEqual({ targets, batched: packets > 0 && packets <= 2 }, { targets: 0, batched: true });
