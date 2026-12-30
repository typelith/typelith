import { project, launch, attachTarget } from "../inspector/inspect-harness.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { connect, openSocket } from "../inspector/inspector-client.mjs";
import { checkResult } from "../inspector/cdp-schema.mjs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { InspectorGateway } from "../../packages/compiler/src/driver/inspector/gateway.ts";
import { listenInspector } from "../../packages/host-node/src/inspector.mjs";
import { compileSource } from "../../packages/compiler/test/support/front-end.mjs";
import { releaseLowering } from "../../packages/compiler/src/mir/pipeline/release-pipeline.ts";
import { createNodeDriverHost } from "../../packages/host-node/src/driver-host.mjs";
import { openLlvm } from "../../packages/host-node/src/libllvm.mjs";
import { link } from "../../packages/compiler/src/driver/toolchain/link.ts";
import { compileUnit } from "../../packages/compiler/src/driver/codegen/llvm-task.ts";
import { emitDevUnits, llvmPipeline } from "../../packages/compiler/src/driver/pipeline.ts";
import { manifestFromRows, installedIndex, linkShards, objectReferences, selectShards, shardFiles, resolveToolchain } from "../../packages/compiler/src/driver/project/prefix.ts";

// Run after lith-native.mjs build and inspect-archive. Real child, signed TCP
// and WebSocket. An early run command would mask a startup deadlock,
// so insist on a context and a second successful request before releasing it.
const prefix = process.env.LITH_HOME;
assert.ok(prefix, "set LITH_HOME to the assembled prefix");
const initial = `import { Worker } from "lith:worker";
class Active { message = "initialized"; }
const a = new Active();
console.log(a.message);
const worker = new Worker(new URL("./worker.ts", import.meta.url));
worker.on("message", message => console.log(String(message)));
setInterval(() => { if (a.message === "") console.log("empty"); }, 100);
`;

test("waits before init and connects hot/1 after CDP release", { timeout: 120000 }, async t => {
  const { dir, entry } = project(t, "inspect-smoke", initial, "app.ts");
  writeFileSync(join(dir, "worker.ts"), 'import { parentPort } from "lith:worker";\nparentPort!.postMessage("worker-ran");\n');
  const command = [nativeLith()];
  const { proc, until, exit, url, stderr, stdout } = await launch(t, entry, command);
  const base = url.replace("ws:", "http:").replace("/node", "");
  const state = JSON.parse(readFileSync(join(dir, ".lith/dev.json"), "utf8"));
  assert.equal(state.pid, proc.pid);
  assert.equal(state.entry, entry);
  assert.equal(state.inspectShard, true);
  assert.equal(base, "http://" + state.host + ":" + state.port);
  assert.match(state.controlToken, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(join(dir, ".lith/.gitignore"), "utf8").trim(), "*");
  const control = new WebSocket("ws://" + state.host + ":" + state.port + "/rpc/" + state.controlToken);
  t.after(() => control.close());
  await once(control, "open");
  const status = once(control, "message");
  control.send(JSON.stringify({ jsonrpc: "2.0", method: "Lith.getStatus", id: "launch" }));
  const response = JSON.parse((await status)[0].data);
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, "launch");
  assert.equal(response.result.revision, 0);
  const version = await (await fetch(base + "/json/version")).json();
  assert.equal(version.webSocketDebuggerUrl, url);
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  t.after(() => socket.close());
  await once(socket, "open");
  const packets = [];
  socket.onmessage = e => packets.push(JSON.parse(e.data));
  const call = (id, method, params) => socket.send(JSON.stringify({ id, method, params }));
  call(1, "Runtime.enable");
  // Pipeline a breakpoint before dev.hello, as an attaching IDE can.
  call(100, "Debugger.setBreakpointByUrl", { url: pathToFileURL(entry).href, lineNumber: 3 });
  await until(() => packets.some(p => p.id === 100));
  const reply = packets.find(p => p.id === 100);
  assert.equal(reply.error, undefined);
  assert.equal(reply.result.locations[0].lineNumber, 3);
  await until(() => packets.some(p => p.method === "Runtime.executionContextCreated"));
  call(2, "Target.getTargets");
  await until(() => packets.some(p => p.id === 2));
  assert.equal(packets.find(p => p.id === 2).result.targetInfos[0].type, "node");
  assert.equal(stdout(), "");
  assert.doesNotMatch(stderr(), /hot-ready/);
  call(10, "NodeWorker.enable", { waitForDebuggerOnStart: true });
  call(11, "Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  call(3, "Runtime.runIfWaitingForDebugger");
  await until(() => packets.some(p => p.method === "Debugger.paused"));
  const pause = packets.find(p => p.method === "Debugger.paused").params;
  assert.equal(pause.callFrames[0].location.lineNumber, 3);
  assert.deepEqual(pause.hitBreakpoints, [reply.result.breakpointId]);
  call(101, "Debugger.removeBreakpoint", { breakpointId: reply.result.breakpointId });
  // A short-lived CLI sets the breakpoint before the dynamic Worker exists.
  let breakpoint;
  control.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id === "worker") breakpoint = message;
  };
  control.send(JSON.stringify({ jsonrpc: "2.0", id: "worker", method: "Debugger.setBreakpointByUrl",
    params: { url: pathToFileURL(join(dir, "worker.ts")).href, lineNumber: 1 } }));
  await until(() => breakpoint);
  assert.equal(breakpoint.id, "worker");
  assert.equal(breakpoint.error, undefined);
  const disconnected = once(control, "close");
  control.close();
  await disconnected;
  call(102, "Debugger.resume");
  const attached = method => packets.find(p => p.method === method)?.params;
  await until(() => attached("NodeWorker.attachedToWorker") && attached("Target.attachedToTarget"));
  assert.equal(attached("Target.attachedToTarget").waitingForDebugger, true);
  assert.doesNotMatch(stdout(), /worker-ran/);
  call(12, "NodeWorker.sendMessageToWorker", {
    sessionId: attached("NodeWorker.attachedToWorker").sessionId,
    message: JSON.stringify({ id: 13, method: "Runtime.runIfWaitingForDebugger" }),
  });
  const workerPause = () => packets.find(p => p.method === "Debugger.paused" &&
    p.sessionId === attached("Target.attachedToTarget").sessionId);
  await until(workerPause);
  assert.deepEqual(workerPause().params.hitBreakpoints, [breakpoint.result.breakpointId]);
  assert.equal(workerPause().params.callFrames[0].location.lineNumber, 1);
  assert.doesNotMatch(stdout(), /worker-ran/);
  socket.send(JSON.stringify({ id: 14, sessionId: workerPause().sessionId, method: "Debugger.resume" }));
  await until(() => stdout().includes("worker-ran") && attached("NodeWorker.detachedFromWorker") && attached("Target.detachedFromTarget"));
  await until(() => stdout().includes("initialized") && stderr().includes("[hot-ready]"));
  // Removing the worker and a live class requires a physical replacement. The same client
  // must see cleared -> created and remain able to issue requests.
  writeFileSync(entry, 'console.log("restarted"); setTimeout(() => console.log("done"), 1200);\n');
  await until(() => stdout().includes("restarted"));
  assert.match(stderr(), /hot-restart/);
  call(4, "Browser.getVersion");
  await until(() => packets.some(p => p.id === 4));
  await until(() => packets.some(p => p.method === "Runtime.consoleAPICalled" && p.params.args[0]?.value === "restarted"));
  const runtime = packets.filter(p => p.method?.startsWith("Runtime."));
  assert.deepEqual(runtime.filter(p => p.method === "Runtime.consoleAPICalled").map(p => p.params.args[0].value).slice(0, 3),
    ["initialized", "worker-ran", "restarted"]);
  const events = runtime.filter(p => p.method !== "Runtime.consoleAPICalled");
  assert.deepEqual(events.map(p => p.method), [
    "Runtime.executionContextCreated", "Runtime.executionContextsCleared", "Runtime.executionContextCreated",
  ]);
  assert.notEqual(events[0].params.context.id, events[2].params.context.id);
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /initialized\s+worker-ran\s+restarted\s+done/);
});

// Run with LITH_HOME pointing to a prefix with the inspect pair installed.

const source = `import { reflect } from "lith:reflect"; let reads = 0;
class Counter {
  @reflect field = 3; @reflect add(x: number): number { return this.field + x; } @reflect fail(): void { throw new Error("nested"); }
  get dangerous(): number { reads++; return 9; }
}
function twice(n: number): number {
  return n * 2;
}
function caller(n: number): number {
  const c = new Counter(); const data = new Uint16Array([7, 300]); const m = new Map<number, number>(); m.set(4, 19);
  const result = twice(n);
  return result + c.field;
}
async function concurrent(n: number): Promise<void> {
  const value = await Promise.resolve(n);
  if (n === 42) console.log("resumed", value);
}
console.log("sync", caller(4), reads);
for (let i = 1; i <= 100; i++) concurrent(i);
function fail(): void { throw new Error("caught"); }
function branch(x: number): void {
  console.log("branch", x);
}
const shared = Promise.resolve(5);
shared.then(x => branch(x));
shared.then(x => branch(x + 1));
setTimeout(() => { try { fail(); } catch { console.log("caught"); } }, 100);
`;

async function attach(t, source) {
  const { entry } = project(t, "inspect-step", source);
  const { url, request, packets, event, until, exit, proc, stderr, stdout } = await attachTarget(t, entry);
  async function call(method, params = {}, failure = false) {
    const msg = await request(method, params);
    if (failure) return assert.match(msg.error?.message ?? "", /SideEffectFreeEvalFailed/);
    assert.equal(msg.error, undefined, method + " " + JSON.stringify(msg.error));
    checkResult(method, msg.result);
    return msg.result;
  }
  await call("Runtime.enable");
  await event("Runtime.executionContextCreated");
  await call("Debugger.enable");

  const file = pathToFileURL(entry).href;
  const script = await until(() => packets.find(p => p.method === "Debugger.scriptParsed" && p.params.url === file)?.params);
  assert.equal((await call("Debugger.getScriptSource", { scriptId: script.scriptId })).scriptSource, source);
  const breakpoint = (lineNumber, condition = "") => call("Debugger.setBreakpointByUrl", { url: file, lineNumber, condition });
  return { url, call, request, packets, entry, file, until, breakpoint, script, exit, proc, stderr, stdout };
}

test("pwa-node attach, sync frames and the 42nd of 100 continuations", { timeout: 120000 }, async t => {
  const { call, packets, until, breakpoint, script, exit, stdout } = await attach(t, source);
  await call("Debugger.setAsyncCallStackDepth", { maxDepth: 4 });
  await breakpoint(10);
  await breakpoint(14, "n === 42");
  let seen = 0;
  async function stop(method, line) {
    await call(method);
    const pause = await until(() => packets.filter(p => p.method === "Debugger.paused")[seen]?.params);
    seen++;
    const frame = pause.callFrames[0];
    assert.equal(frame.location.lineNumber, line, JSON.stringify(pause));
    assert.equal(frame.location.scriptId, script.scriptId);
    return pause;
  }
  const evaluate = (pause, expression, failure = false, index = 0) => call("Debugger.evaluateOnCallFrame", {
    expression, callFrameId: pause.callFrames[index].callFrameId, throwOnSideEffect: true,
  }, failure);
  const caller = await stop("Runtime.runIfWaitingForDebugger", 10);
  assert.equal((await evaluate(caller, "n + c.field")).result.value, 7);
  assert.equal((await evaluate(caller, "data[1]")).result.value, 300);
  assert.equal((await evaluate(caller, "m.get(n)")).result.value, 19);
  await evaluate(caller, "c.dangerous", true);
  await evaluate(caller, "n = 0", true);
  assert.equal((await call("Runtime.evaluate", { expression: "n + 1", throwOnSideEffect: true })).result.value, 5);
  const jit = expression => call("Debugger.evaluateOnCallFrame", {
    callFrameId: caller.callFrames[0].callFrameId, expression, throwOnSideEffect: false,
  });
  assert.equal((await jit("c.add(n)")).result.value, 7);
  assert.equal((await jit("c.field = n + 1")).result.value, 5);
  assert.equal((await evaluate(caller, "c.field")).result.value, 5);
  await assert.rejects(jit("c.fail()"), /Evaluation threw/);
  const scope = caller.callFrames[0].scopeChain[0].object.objectId;
  const locals = (await call("Runtime.getProperties", { objectId: scope })).result;
  assert.equal(locals.find(l => l.name === "result").value.description, "<uninitialized>");
  const inner = await stop("Debugger.stepInto", 6);
  assert.equal((await evaluate(inner, "n", false, 1)).result.value, 4);
  const outer = await stop("Debugger.stepOut", 11);
  await assert.rejects(evaluate(inner, "n"), /Stale callFrameId/);
  assert.equal((await evaluate(outer, "result")).result.value, 8);
  const initial = await stop("Debugger.resume", 14);
  assert.equal((await evaluate(initial, "n")).result.value, 42);
  const resumed = await stop("Debugger.stepOver", 15);
  assert.equal((await evaluate(resumed, "value")).result.value, 42);
  assert.equal(resumed.asyncStackTrace.description, "await");
  await breakpoint(21);
  const first = await stop("Debugger.resume", 21);
  const second = await stop("Debugger.resume", 21);
  assert.equal(first.asyncStackTrace.description, "Promise.then");
  assert.notEqual(first.asyncStackTrace.callFrames[0].lineNumber, second.asyncStackTrace.callFrames[0].lineNumber);
  await call("Debugger.setPauseOnExceptions", { state: "caught" });
  const thrown = await stop("Debugger.resume", 19);
  assert.equal(thrown.reason, "exception");
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /sync 13 0\s+resumed 42/);

});

test("two CDP clients span 20 generations, a rejected initializer and restart", { timeout: 240000 }, async t => {
  const version = (n, bad = false, restart = false) => `${bad ? 'import { bad } from "./bad.js";' : ""}
function tick(): number {
  const n = ${n};
  return n${bad ? " + bad()" : ""};
}
${restart ? "" : "class Live { field = 0; } const live = new Live();"}
${restart ? "setTimeout" : "setInterval"}(() => { const n = tick(); if (n < 0) console.log(${restart ? "n" : "live.field"}); }, 50);
`;
  const { url, call, packets, until, entry, breakpoint, stderr, file, exit } = await attach(t, version(0));
  const list = await (await fetch(url.replace("ws:", "http:").replace("/node", "/json/list"))).json();
  const chrome = await connect(list[0].webSocketDebuggerUrl, t.signal);
  t.after(() => chrome.close());
  await chrome.call("Runtime.enable");
  await chrome.call("Target.setAutoAttach", { flatten: true, autoAttach: true, waitForDebuggerOnStart: false });
  const original = await chrome.event("Runtime.executionContextCreated");
  const parsed = () => packets.filter(p => p.method === "Debugger.scriptParsed" && p.params.url === file);
  const bp = await breakpoint(3);
  assert.equal(bp.locations.length, 1);
  let seen = 0;
  const check = async n => {
    const paused = await until(() => packets.filter(p => p.method === "Debugger.paused")[seen]?.params);
    seen++;
    const frame = paused.callFrames[0];
    assert.equal(frame.location.lineNumber, 3);
    assert.equal(frame.location.scriptId, parsed().at(-1).params.scriptId);
    assert.deepEqual(paused.hitBreakpoints, [bp.breakpointId]);
    const result = await call("Debugger.evaluateOnCallFrame", {
      expression: "n", callFrameId: frame.callFrameId, throwOnSideEffect: true,
    });
    assert.equal(result.result.value, n);
    assert.ok((await chrome.call("Target.getTargets")).targetInfos.length);
    await call("Debugger.setBreakpointsActive", { active: false });
  };
  await call("Runtime.runIfWaitingForDebugger");
  await check(0);
  for (let n = 1; n <= 20; n++) {
    const count = parsed().length;
    writeFileSync(entry, version(n));
    if (n === 1) {
      await delay(300);
      assert.equal(parsed().length, count);
    }
    await call("Debugger.resume");
    await until(() => parsed().length > count);
    assert.doesNotMatch(stderr(), /hot-restart/);
    await call("Debugger.setBreakpointsActive", { active: true });
    await check(n);
  }
  const count = parsed().length;
  writeFileSync(join(entry, "..", "bad.ts"), 'export function bad(): number { return 1; } throw new Error("reject");');
  writeFileSync(entry, version(21, true));
  await call("Debugger.resume");
  await until(() => stderr().includes("[hot-rollback]"));
  assert.equal(parsed().length, count);
  await call("Debugger.setBreakpointsActive", { active: true });
  await check(20);
  writeFileSync(entry, version(22, false, true));
  await call("Debugger.resume");
  await until(() => stderr().includes("[hot-restart]"));
  // The replacement starts with what this client last asked for, and that was no stops.
  await until(() => packets.some(p => p.method === "Runtime.executionContextsCleared"));
  await call("Debugger.setBreakpointsActive", { active: true });
  await check(22);
  await chrome.event("Runtime.executionContextsCleared");
  const replacement = await chrome.event("Runtime.executionContextCreated");
  assert.notEqual(replacement.context.id, original.context.id);
  assert.ok(!packets.some(p => p.method === "Runtime.executionContextDestroyed"));
  await call("Debugger.removeBreakpoint", { breakpointId: bp.breakpointId });
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.doesNotMatch(stderr(), /"code":"startup_exit"/);
});

// The debugger walks records in the stack frames of the program. One that stays behind points into a dead frame, and would stand
// in every stack from then on.
test("every way out of a function takes its record along", { timeout: 180000 }, async t => {
  const { call, packets, until, breakpoint, exit, stdout } = await attach(t, `function here(way: string): void {
  console.log(way);
}
function check(n: number): number { if (n > 0) throw new Error("no"); return n; }
function* numbers(): Generator<number> {
  try { yield 1; yield 2; } finally { here("closing"); }
}
async function waits(fails: boolean): Promise<number> {
  try { await null; return check(fails ? 1 : 0); } catch { await null; return 2; } finally { await null; }
}
async function* ticks(): AsyncGenerator<number> {
  try { yield 1; yield 2; } finally { await null; }
}
const ways: [string, () => void | Promise<unknown>][] = [
  ["a return", () => { check(0); }],
  ["a throw", () => { check(1); }],
  ["a throw through a sort", () => { [3, 1, 2].sort(() => check(1)); }],
  ["a throw through a replacement", () => { "a-b".replace(/-/, () => String(check(1))); }],
  ["a throw through a reviver", () => { JSON.parse("[1]", () => check(1)); }],
  ["a generator closed early", () => { for (const n of numbers()) { check(0); break; } }],
  ["a generator thrown into", () => { const g = numbers(); g.next(); g.throw(new Error("in")); }],
  ["a wait inside a try", () => waits(false)],
  ["a wait inside a try that fails", () => waits(true)],
  ["an async generator closed early", async () => { for await (const n of ticks()) { check(0); break; } }],
];
async function main(): Promise<void> {
  await null;
  here("start");
  for (const [way, leave] of ways) {
    try { await leave(); } catch { await null; }
    here(way);
  }
}
main();
`);
  await breakpoint(1);
  let seen = 0;
  const stop = async method => {
    await call(method);
    const { callFrames } = await until(() => packets.filter(p => p.method === "Debugger.paused")[seen]?.params);
    seen++;
    const { result } = await call("Debugger.evaluateOnCallFrame", { callFrameId: callFrames[0].callFrameId, expression: "way", throwOnSideEffect: true });
    return [result.value, callFrames.map(f => f.functionName)];
  };
  const [first, base] = await stop("Runtime.runIfWaitingForDebugger");
  assert.equal(first, "start");
  assert.deepEqual(base.slice(0, 2).map(name => name.split(/[.$@]/)[0]), ["here", "main"]);
  for (const way of ["a return", "a throw", "a throw through a sort", "a throw through a replacement", "a throw through a reviver",
    "closing", "a generator closed early", "closing", "a generator thrown into", "a wait inside a try", "a wait inside a try that fails",
    "an async generator closed early"]) {
    await t.test(way, async () => {
      const [name, frames] = await stop("Debugger.resume");
      assert.equal(name, way);
      if (way === "closing") assert.ok(frames.length > base.length && frames.some(f => f.includes("numbers")), frames.join());
      else assert.deepEqual(frames, base);
    });
  }
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /an async generator closed early\s*$/);
});

test("a step over the end of a function stops in its caller, not in the next call from there", { timeout: 120000 }, async t => {
  const { call, packets, until, breakpoint, exit } = await attach(t, `function f(): number {
  const a = 1;
  return a;
}
function g(): number {
  const b = 2;
  return b;
}
function sum(): void {
  const s = f() + g();
  console.log(s);
}
sum();
`);
  await breakpoint(2);
  let seen = 0;
  const stop = async method => {
    await call(method);
    return (await until(() => packets.filter(p => p.method === "Debugger.paused")[seen++]?.params ?? (seen--, undefined))).callFrames[0];
  };
  assert.equal((await stop("Runtime.runIfWaitingForDebugger")).location.lineNumber, 2);
  const after = await stop("Debugger.stepOver");
  assert.deepEqual([after.functionName, after.location.lineNumber], ["sum", 10]);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
});

// A patch comes when no function runs, but a coroutine may wait: its old code goes on with the old description of itself.
test("a coroutine of a replaced version keeps its own lines and variables", { timeout: 180000 }, async t => {
  const version = lines => `${lines}const held: { go: () => void } = { go: () => {} };
async function old(seed: number): Promise<void> {
  await new Promise<void>(resolve => { held.go = resolve; });
  const value = seed + ${lines.length + 1};
  console.log("value", value);
}
function tick(): number { return ${lines.length}; }
let started = false;
const timer = setInterval(() => {
  if (!started) { started = true; old(40); }
  if (tick() > 0) { clearInterval(timer); held.go(); }
}, 50);
`;
  const { call, packets, until, entry, file, breakpoint, stderr, stdout, exit } = await attach(t, version(""));
  const parsed = () => packets.filter(p => p.method === "Debugger.scriptParsed" && p.params.url === file);
  const first = parsed().at(-1).params.scriptId;
  const bp = await call("Debugger.setBreakpoint", { location: { scriptId: first, lineNumber: 4 } });
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => stderr().includes("[hot-ready]"));
  await delay(300);
  writeFileSync(entry, version("\n\n"));
  const { callFrames, hitBreakpoints } = await until(() => packets.find(p => p.method === "Debugger.paused")?.params);
  assert.doesNotMatch(stderr(), /hot-restart/);
  assert.ok(parsed().length > 1);
  assert.deepEqual(hitBreakpoints, [bp.breakpointId]);
  assert.deepEqual([callFrames[0].location.scriptId, callFrames[0].location.lineNumber], [first, 4]);
  assert.equal((await call("Debugger.evaluateOnCallFrame", {
    callFrameId: callFrames[0].callFrameId, expression: "value", throwOnSideEffect: true,
  })).result.value, 41);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /value 41/);
});

// With the one-byte poll a million iterations can finish before the stdout
// notification makes a round trip. Keep a longer bounded loop and the same stop.
test("Debugger.pause interrupts a tight loop at a back edge", { timeout: 90000 }, async t => {
  const { call, packets, until, exit, stdout } = await attach(t, `function busy(n: number): number {
  console.log("started");
  while (n > 0) n--;
  return n;
}
console.log(busy(100000000));
`);
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => stdout().includes("started"));
  await call("Debugger.pause");
  const pause = await until(() => packets.find(p => p.method === "Debugger.paused")?.params);
  assert.equal(pause.callFrames[0].functionName, "busy");
  assert.equal(pause.callFrames[0].location.lineNumber, 2);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /started\s+0/);
});

test("live async parent slots, then caught runtime exception", { timeout: 120000 }, async t => {
  const { call, until, packets, breakpoint, exit, stdout } = await attach(t, `async function child(): Promise<number> {
  await Promise.resolve(1);
  return 2;
}
async function parent(seed: number): Promise<void> {
  const value = await child();
  console.log("parent", value + seed);
  try { JSON.parse("{"); } catch { console.log("caught parse"); }
}
parent(40);
`);
  await call("Debugger.setAsyncCallStackDepth", { maxDepth: 5 });
  await breakpoint(2);
  await call("Runtime.runIfWaitingForDebugger");
  const stop = index => until(() => packets.filter(p => p.method === "Debugger.paused")[index]?.params);
  const child = await stop(0);
  const parent = child.callFrames.find(f => f.functionName.includes("parent") && f.location.lineNumber === 5);
  assert.ok(parent, JSON.stringify(child));
  assert.equal((await call("Debugger.evaluateOnCallFrame", {
    callFrameId: parent.callFrameId, expression: "seed", throwOnSideEffect: true,
  })).result.value, 40);
  await call("Debugger.setPauseOnExceptions", { state: "caught" });
  await call("Debugger.stepOut");
  const resumed = await stop(1);
  assert.equal(resumed.callFrames[0].location.lineNumber, 6);
  assert.equal(resumed.reason, "step");
  await call("Debugger.resume");
  const exception = await stop(2);
  assert.equal(exception.reason, "exception");
  assert.ok(exception.data);
  assert.ok(exception.callFrames.some(f => f.location.lineNumber === 7 && f.functionName.includes("parent")));
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /parent 42\s+caught parse/);
  assert.equal(packets.filter(p => p.method === "Debugger.paused").length, 3);
});

test("source bindings distinguish direct entry, fall-through, captured TDZ and writable homes", { timeout: 120000 }, async t => {
  const text = `function choose(n: number) {
  switch (n) {
    case 0:
      const earlier = 73;
      console.log(earlier);
    case 1:
      console.log(n);
  }
}
function outer() {
  function peek() {
    return later;
  }
  try { peek(); } catch {}
  let later = 17;
  console.log(peek());
}
function update(n: number) {
  const big = 123456789012345678901234567890n;
  let x = n;
  try { x = n + 1; } catch { x++; }
  console.log(x, big);
}
choose(1); choose(0); outer(); update(4);`;
  const { call, packets, until, breakpoint, exit, stdout } = await attach(t, text);
  for (const line of [6, 11, 21]) await breakpoint(line);
  let seen = 0;
  async function pause(line) {
    await call(seen ? "Debugger.resume" : "Runtime.runIfWaitingForDebugger");
    const event = await until(() => packets.filter(p => p.method === "Debugger.paused")[seen]?.params);
    seen++;
    const frame = event.callFrames[0];
    assert.equal(frame.location.lineNumber, line);
    const { result } = await call("Runtime.getProperties", { objectId: frame.scopeChain[0].object.objectId });
    return { frame, locals: Object.fromEntries(result.map(p => [p.name, p])) };
  }
  assert.equal((await pause(6)).locals.earlier.value.description, "<uninitialized>");
  assert.equal((await pause(6)).locals.earlier.value.value, 73);
  assert.equal((await pause(11)).locals.later.value.description, "<uninitialized>");
  assert.equal((await pause(11)).locals.later.value.value, 17);
  const { frame, locals } = await pause(21);
  assert.equal(locals.x.value.value, 5);
  assert.equal(locals.big.value.type, "bigint");
  assert.equal(locals.big.value.unserializableValue, "123456789012345678901234567890n");
  assert.equal(locals.x.writable, true);
  assert.equal(locals.n.writable, false);
  const write = (variableName, newValue = { value: 81 }) => call("Debugger.setVariableValue", {
    callFrameId: frame.callFrameId, scopeNumber: 0, variableName, newValue,
  });
  await assert.rejects(write("n"), /Read-only binding/);
  // What JSON cannot carry comes by name.
  await write("x", { unserializableValue: "-Infinity" });
  const named = await call("Runtime.getProperties", { objectId: frame.scopeChain[0].object.objectId });
  assert.equal(named.result.find(p => p.name === "x").value.unserializableValue, "-Infinity");
  await write("x");
  const edited = await call("Runtime.getProperties", { objectId: frame.scopeChain[0].object.objectId });
  assert.equal(edited.result.find(p => p.name === "x").value.value, 81);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /81 123456789012345678901234567890n/);
});

// Exercise release MIR under the dev image ABI. The public CLI deliberately
// rejects --release --inspect. Build through the same emit and LLVM seams.
const optimizedSource = `class Scale {
  twice(input: number): number {
    const scaled = input * 2;
    return scaled;
  }
}
async function compute(seed: number) {
  const factor = new Scale();
  const before = factor.twice(seed);
  const after = await Promise.resolve(before);
  console.log(seed, before, after);
}
compute(21);`;

test("M2/M3 + LLVM O2 expose correct inlined and resumed locals over CDP", { timeout: 180000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "cdp-opt-"));
  const llvm = openLlvm();
  const host = createNodeDriverHost();
  const index = installedIndex(host, {}, "inspect");
  const roots = selectShards(index, new Set());
  const baseTc = resolveToolchain(host, llvm.hostTriple(), { shards: shardFiles(host, index, roots) });
  const url = pathToFileURL(join(dir, "main.ts")).href;
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", url, false, true);
  t.after(async () => {
    await gateway.close();
    llvm.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const fe = await compileSource(optimizedSource, { stdClosure: true });
  const manifest = { ...manifestFromRows(index.rows, index.dir), lineTables: true };
  let optimized;
  const units = emitDevUnits(fe, manifest, releaseLowering({}, r => optimized = r), undefined, false);
  const instances = optimized.modules.flatMap(m => m.instances);
  assert.ok(optimized.stats.get("m3-inline-small").rewrites > 0);
  assert.ok(optimized.stats.get("m3-specialize-access").rewrites > 0);
  const moduleFiles = new Map([...fe.moduleFiles].map(([key, { packageDir }]) => [key, { file: join(dir, "main.ts"), packageDir }]));
  gateway.registerImage(0, { sourceBytes: fe.sourceBytes, moduleFiles }, instances);
  const objectBytes = [];
  const objects = units.map((unit, i) => {
    const file = join(dir, i + ".o");
    const bytes = compileUnit(host, llvm, { unit, spec: { triple: baseTc.triple, cpu: baseTc.cpu, features: baseTc.features, level: 2 },
      pipeline: llvmPipeline(2), llPath: file + ".ll" });
    objectBytes.push(bytes);
    writeFileSync(file, bytes);
    return file;
  });
  const shards = shardFiles(host, index, linkShards(host, index, roots, objectReferences(objectBytes)));
  const tc = resolveToolchain(host, llvm.hostTriple(), { shards });
  const exe = join(dir, "app");
  await link(host, tc, objects, exe, manifest.links);
  const child = spawn(exe, [], { env: { ...process.env, ...gateway.env(false) }, stdio: "inherit" });
  const exit = once(child, "exit", { signal: t.signal });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
  const c = await connect("ws://127.0.0.1:" + gateway.port + "/node", t.signal);
  await c.call("Runtime.enable");
  await c.call("Debugger.enable");
  for (const lineNumber of [3, 10]) await c.call("Debugger.setBreakpointByUrl", { url, lineNumber });
  await c.call("Runtime.runIfWaitingForDebugger");
  for (const [line, locals] of [[3, { input: 21, scaled: 42 }], [10, { seed: 21, before: 42, after: 42 }]]) {
    const pause = await c.event("Debugger.paused");
    const frame = pause.callFrames[0];
    assert.equal(pause.hitBreakpoints.length, 1);
    assert.equal(frame.location.lineNumber, line);
    assert.match(frame.functionName, /compute/);
    for (const [expression, expected] of Object.entries(locals)) {
      const { result } = await c.call("Debugger.evaluateOnCallFrame", {
        expression, callFrameId: frame.callFrameId, throwOnSideEffect: true,
      });
      assert.equal(result.value, expected, expression);
    }
    await c.call("Debugger.removeBreakpoint", { breakpointId: pause.hitBreakpoints[0] });
    await c.call("Debugger.resume");
  }
  assert.deepEqual(await exit, [0, null]);
});

test("async call chains cost a line number per statement, and end with the client that asked", { timeout: 120000 }, async t => {
  process.env.LITH_INSPECT_STATS = "1";
  t.after(() => { delete process.env.LITH_INSPECT_STATS; });
  const { call, until, exit, stdout, stderr } = await attach(t, `function spin(n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum = sum + i;
  }
  return sum;
}
let ticks = 0;
const timer = setInterval(() => {
  const begin = performance.now();
  spin(300000);
  console.log("spin " + (performance.now() - begin));
  if (++ticks === 45) clearInterval(timer);
}, 20);
`);
  const spins = () => (stdout().match(/spin [\d.]+\n/g) ?? []).map(l => Number(l.slice(5)));
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => spins().length >= 15);
  await call("Debugger.setAsyncCallStackDepth", { maxDepth: 32 });
  const on = spins().length;
  await until(() => spins().length >= 30);
  await call("Debugger.disable");
  const off = spins().length;
  assert.deepEqual(await exit, [0, null]);
  const median = rows => rows.toSorted((a, b) => a - b)[rows.length >> 1];
  t.diagnostic(`300k iterations: before ${median(spins().slice(0, on))} ms, recording ${median(spins().slice(on + 1, off))} ms, after ${median(spins().slice(off + 1))} ms`);
  const stats = await until(() => stderr().match(/\[inspect-stats\] (\{.*\})/)?.[1]);
  t.diagnostic(stats);
  assert.ok(JSON.parse(stats).pollFull < 1000, stats);
});

test("a parent suspended before any breakpoint existed still shows its line and variables", { timeout: 120000 }, async t => {
  const { call, until, packets, breakpoint, exit, stdout } = await attach(t, `async function child(): Promise<number> {
  await new Promise<void>(resolve => setTimeout(resolve, 1500));
  return 2;
}
async function parent(seed: number): Promise<void> {
  console.log("waiting");
  const value = await child();
  console.log("parent", value + seed);
}
parent(40);
`);
  await call("Debugger.setAsyncCallStackDepth", { maxDepth: 5 });
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => stdout().includes("waiting"));
  await breakpoint(2);
  const pause = await until(() => packets.find(p => p.method === "Debugger.paused")?.params);
  const parent = pause.callFrames.find(f => f.functionName.includes("parent"));
  assert.equal(parent?.location.lineNumber, 6, JSON.stringify(pause));
  assert.equal((await call("Debugger.evaluateOnCallFrame", {
    callFrameId: parent.callFrameId, expression: "seed", throwOnSideEffect: true,
  })).result.value, 40);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /parent 42/);
});

test("what a stop handed out is released when the program goes on", { timeout: 120000 }, async t => {
  const { call, request, packets, until, breakpoint, exit } = await attach(t, `let n = 0;
function work(o: { n: number }): void {
  o.n++;
  n += o.n;
}
setTimeout(() => { for (let i = 0; i < 12; i++) work({ n: i }); console.log(n); }, 100);
`);
  await breakpoint(2);
  let seen = 0;
  const stopped = async () => {
    const pause = await until(() => packets.filter(p => p.method === "Debugger.paused")[seen]?.params);
    seen++;
    return pause.callFrames[0];
  };
  const local = async frame => (await call("Runtime.getProperties", { objectId: frame.scopeChain[0].object.objectId }))
    .result.find(l => l.name === "o").value.objectId;
  await call("Runtime.runIfWaitingForDebugger");
  let frame = await stopped();
  const kept = (await call("Debugger.evaluateOnCallFrame", {
    expression: "o", callFrameId: frame.callFrameId, objectGroup: "watch", throwOnSideEffect: true })).result.objectId;
  const old = [];
  for (let i = 0; i < 10; i++) {
    old.push(await local(frame));
    await call("Debugger.resume");
    frame = await stopped();
  }
  for (const objectId of old) {
    assert.match((await request("Runtime.getProperties", { objectId })).error?.message ?? "still held", /Invalid objectId/);
  }
  await call("Runtime.getProperties", { objectId: kept });
  await call("Runtime.getProperties", { objectId: await local(frame) });
  await call("Debugger.disable");
  assert.deepEqual(await exit, [0, null]);
});

test("conditions compare strings and combine; one that cannot be evaluated stops and says why once", { timeout: 120000 }, async t => {
  const { call, request, packets, until, breakpoint, exit } = await attach(t, `let count = 0;
function check(name: string, n: number, list: number[], head: { host: string }): void {
  const lone = "\\uD800";
  console.log("tick", name, n, lone.length, list.length, head.host);
}
const timer = setInterval(() => { check("x", ++count, [1], { host: "a" }); if (count === 60) clearInterval(timer); }, 50);
`);
  assert.equal((await request("Log.enable")).error, undefined);
  await call("Runtime.runIfWaitingForDebugger");
  const pauses = () => packets.filter(p => p.method === "Debugger.paused");
  const logs = () => packets.filter(p => p.method === "Log.entryAdded").map(p => p.params.entry);
  const stop = async (condition, times = 1) => {
    // Counted before the breakpoint is set: its first stop can arrive together with the reply.
    let seen = pauses().length;
    const { breakpointId } = await breakpoint(3, condition);
    for (let i = 0; i < times; i++, seen++) {
      const ticks = packets.filter(p => p.method === "Runtime.consoleAPICalled").length;
      if (i) await call("Debugger.resume");
      const passed = () => packets.filter(p => p.method === "Runtime.consoleAPICalled").length - ticks > 10;
      await until(() => pauses().length > seen || passed());
      assert.equal(pauses().length, seen + 1, condition + " never stopped");
      assert.deepEqual(pauses().at(-1).params.hitBreakpoints, [breakpointId]);
    }
    await call("Debugger.removeBreakpoint", { breakpointId });
    await call("Debugger.resume");
  };
  await stop('name === "x"');
  await stop("n > 0 && n < 1000000");
  await stop('name === "y" || !(n < 1)');
  await stop('n < 1e6 && n < 0x1000 && .5 < n && n < Infinity && n !== NaN && head["host"] === "a"');
  await stop('list[5] === undefined && !(lone === "\uFFFD")');
  assert.deepEqual(logs(), []);
  await stop("nosuch > 0", 3);
  assert.equal(logs().length, 1, JSON.stringify(logs()));
  assert.equal(logs()[0].level, "warning");
  assert.match(logs()[0].text, /sample\.ts:4 .*`nosuch > 0` could not be evaluated/);
  assert.deepEqual(await exit, [0, null]);
});

test("an uncaught exception reaches the client with its message, place and stack", { timeout: 120000 }, async t => {
  const { call, until, packets, file, stderr, proc, exit } = await attach(t, `function fail(n: number): void {
  if (n > 0) throw new RangeError("boom " + n);
}
setTimeout(() => { fail(7); }, 100);
`);
  await call("Runtime.runIfWaitingForDebugger");
  const details = (await until(() => packets.find(p => p.method === "Runtime.exceptionThrown"))).params.exceptionDetails;
  t.diagnostic(JSON.stringify(details));
  // The statement that throws, which is not the first one of its function.
  assert.ok(details.exception.description.startsWith(`RangeError: boom 7\n    at fail (${file}:2:14)\n`), details.exception.description);
  assert.deepEqual([details.url, details.lineNumber], [file, 1]);
  assert.equal(details.stackTrace.callFrames[0].functionName, "fail");
  await until(() => /the program exited with code 1;[^]*"code":"runtime_exit"/.test(stderr()));
  assert.equal(packets.filter(p => p.method === "Runtime.exceptionThrown").length, 1);
  proc.kill();
  await exit;
});

for (const [how, end, code, thrown] of [
  ["process.exit()", "exit(3);", 3, 0],
  ["an uncaught error", "throw new RangeError(\"last\");", 1, 1],
]) test(`${how} ends the program only after its client has all that was said`, { timeout: 120000 }, async t => {
  const { call, until, packets, stderr, proc, exit } = await attach(t, `import { exit } from "lith:process";
setTimeout(() => {
  for (let i = 0; i < 1500; i++) console.log(i, "y".repeat(1000));
  ${end}
}, 100);
if (Date.now() < 0) exit(0);
`);
  await call("Runtime.enable");
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => new RegExp(`the program exited with code ${code};`).test(stderr()));
  await until(() => packets.some(p => p.method === "Runtime.executionContextsCleared"));
  const said = packets.filter(p => p.method === "Runtime.consoleAPICalled").map(p => p.params.args[0].value);
  assert.deepEqual(said, Array.from({ length: 1500 }, (_, i) => i));
  assert.equal(packets.filter(p => p.method === "Runtime.exceptionThrown").length, thrown);
  proc.kill();
  await exit;
});

test("a debugger stays connected while the program is gone and stops in the one the next save starts", { timeout: 120000 }, async t => {
  const source = end => `let n = 0;
setInterval(() => {
  n++;
  if (n === ${end}) throw new RangeError("boom");
  if (n < 4) return;
  n = 4;
}, 50);
`;
  const { url, call, until, packets, entry, breakpoint, stderr } = await attach(t, source(3));
  const count = method => packets.filter(p => p.method === method).length;
  // Never reached by the program that dies.
  const { breakpointId } = await breakpoint(5);
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => /the program exited with code 1;[^]*"code":"runtime_exit"/.test(stderr()));
  await until(() => count("Runtime.executionContextsCleared") === 1);
  assert.equal(count("Debugger.paused"), 0);

  // `lith inspect` is told why there is nothing to look at, at once.
  const state = JSON.parse(readFileSync(join(dirname(entry), ".lith/dev.json"), "utf8"));
  const replies = [];
  const control = await openSocket("ws://" + state.host + ":" + state.port + "/rpc/" + state.controlToken, t.signal, msg => replies.push(msg));
  t.after(() => control.close());
  const ask = (id, method, params = {}) => control.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  ask(1, "Lith.getStatus");
  ask(2, "Lith.getTree");
  ask(3, "Debugger.setBreakpointByUrl", { url: pathToFileURL(entry).href, lineNumber: 2 });
  await until(() => replies.length === 3);
  const reply = id => replies.find(r => r.id === id);
  assert.equal(reply(1).result.state, "error");
  for (const id of [2, 3]) assert.match(reply(id).error?.message ?? "", /exited with code 1/);

  // A debugger may also connect now; its requests wait for the program.
  const late = [];
  const second = await openSocket(url, t.signal, msg => late.push(msg));
  t.after(() => second.close());
  for (const [id, method] of [[1, "Runtime.enable"], [2, "Debugger.enable"]]) second.send(JSON.stringify({ id, method }));

  const contexts = count("Runtime.executionContextCreated");
  writeFileSync(entry, source(1000));
  await until(() => count("Debugger.paused") === 1);
  assert.equal(count("Runtime.executionContextCreated"), contexts + 1);
  const { hitBreakpoints, callFrames } = packets.find(p => p.method === "Debugger.paused").params;
  assert.deepEqual(hitBreakpoints, [breakpointId]);
  assert.equal(callFrames[0].location.lineNumber, 5);
  await until(() => late.some(p => p.method === "Debugger.paused"));
  assert.ok(late.some(p => p.method === "Runtime.executionContextCreated"));
  assert.deepEqual(late.filter(p => p.id).map(p => [p.id, p.error]), [[1, undefined], [2, undefined]]);
  await call("Debugger.removeBreakpoint", { breakpointId });
  await call("Debugger.resume");
  await until(() => count("Debugger.resumed") === 1);
});

test("a stopped program's collections and buffers have contents; a waiting one profiles as idle", { timeout: 120000 }, async t => {
  const { call, packets, until, breakpoint, exit } = await attach(t, `function look(): void {
  const map = new Map<string, number>([["gone", 0], ["a", 1]]);
  map.delete("gone");
  const set = new Set<number>([7, 8]);
  const words = new Uint16Array([300, 400]);
  const raw = new ArrayBuffer(2);
  new Uint8Array(raw)[1] = 9;
  console.log(map.size, set.size, words.length, raw.byteLength);
}
function busy(): void { let n = 0; for (let i = 0; i < 1000; i++) n += i; console.log(n); }
setTimeout(() => { look(); busy(); setTimeout(() => {}, 1500); }, 0);
`);
  await breakpoint(7);
  await call("Runtime.runIfWaitingForDebugger");
  const frame = (await until(() => packets.find(p => p.method === "Debugger.paused")?.params)).callFrames[0];
  const read = async objectId => (await call("Runtime.getProperties", { objectId })).result;
  const locals = await read(frame.scopeChain[0].object.objectId);
  const contents = async name => Object.fromEntries((await read(locals.find(l => l.name === name).value.objectId))
    .map(p => [p.name, p.value.value]));
  assert.deepEqual(await contents("map"), { size: 1, "key 0": "a", "value 0": 1 });
  assert.deepEqual(await contents("set"), { size: 2, "value 0": 7, "value 1": 8 });
  const words = await contents("words"), raw = await contents("raw");
  assert.deepEqual([words.length, words[0], words[1]], [2, 300, 400]);
  assert.deepEqual([raw.byteLength, raw[0], raw[1]], [2, 0, 9]);
  await call("Profiler.enable");
  await call("Profiler.start");
  await call("Debugger.resume");
  await delay(1000);
  const { profile } = await call("Profiler.stop");
  const idle = profile.nodes.find(n => n.callFrame.functionName === "(idle)");
  assert.ok(idle, "no idle node in " + profile.nodes.map(n => n.callFrame.functionName));
  // A sample's time is that until the next one.
  const after = [...profile.timeDeltas.slice(1), profile.endTime - profile.startTime - profile.timeDeltas.reduce((a, b) => a + b, 0)];
  const waited = after.reduce((sum, delta, i) => sum + (profile.samples[i] === idle.id ? delta : 0), 0);
  assert.ok(waited > 500_000, `idle for ${waited}us of 1s`);
  assert.deepEqual(await exit, [0, null]);
});

test("a $-named local can be read", { timeout: 120000 }, async t => {
  const { call, packets, until, breakpoint, exit, stdout } = await attach(t, `function look(): void {
  const $el = 3;
  let x = 4;
  console.log($el, x);
}
setTimeout(look, 0);
`);
  await breakpoint(3);
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => packets.find(p => p.method === "Debugger.paused"));
  const dollar = await call("Runtime.evaluate", { expression: "$el" });
  assert.equal(dollar.result.value, 3);
  await call("Debugger.resume");
  assert.deepEqual(await exit, [0, null]);
  assert.match(stdout(), /3 4/);
});
