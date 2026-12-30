import assert from "node:assert/strict";
import { once } from "node:events";
import { devClient } from "./dev-client.mjs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "../src/driver/cli.ts";
import { InspectorGateway } from "../src/driver/inspector/gateway.ts";
import { fileUrl, cdpPosition } from "../src/driver/inspector/source.ts";
import { listenInspector } from "../../host-node/src/inspector.mjs";

test("inspection is dev-only and source positions count UTF-16", () => {
  for (const cmd of ["build", "run", "check"]) assert.throws(() => parseArgs([cmd, "--inspect"]));
  assert.throws(() => parseArgs(["dev", "--inspect-brk", "--release"]));
  assert.throws(() => parseArgs(["dev", "--inspect=0.0.0.0:1234"]));
  assert.equal(parseArgs(["dev", "--inspect-brk"]).flags.get("--inspect-brk"), "0");
  assert.equal(fileUrl("/home/用户/a b/#文%.ts"), "file:///home/%E7%94%A8%E6%88%B7/a%20b/%23%E6%96%87%25.ts");
  const pos = cdpPosition(2, "😀".length + 1);
  assert.deepEqual(pos, { lineNumber: 1, columnNumber: 2 });
});

async function client(t, url) {
  const socket = new WebSocket(url);
  t.after(() => socket.close());
  await once(socket, "open");
  const messages = [];
  socket.onmessage = e => messages.push(JSON.parse(e.data));
  async function take(match) {
    while (!messages.some(match)) await delay(5, undefined, { signal: t.signal });
    return messages.splice(messages.findIndex(match), 1)[0];
  }
  let seq = 0;
  return {
    messages, take,
    async call(method, params = {}, sessionId) {
      const id = ++seq;
      socket.send(JSON.stringify({ id, method, params, sessionId }));
      const response = await take(m => m.id === id);
      assert.equal(response.sessionId, sessionId);
      assert.equal(response.error, undefined);
      return response.result;
    },
  };
}

test("discovery, direct attach, both worker transports and restart share one gateway", { timeout: 10000 }, async t => {
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "file:///demo.ts", true, true);
  t.after(() => gateway.close());
  const reads = [];
  gateway.recorder = { absorb: s => reads.push([s.real, s.keys, s.slowUs]) };
  const query = gateway.query;
  const sample = { frame: 1, real: [[1, 2, 3, 4]], keys: [[20, 65, 0, 1]], slowUs: 80000 };
  gateway.query = () => async () => sample;
  try {
    const target = { thread: 0, elements: { handle: async () => ({}) } };
    gateway.targets.set(0, target);
    await gateway.probe(target).status();
    await gateway.ui({}, target, { method: "Lith.getTree" });
    gateway.dispatch({ control: true }, { id: 1, method: "Lith.getStatus" });
    await Promise.resolve();
    assert.deepEqual(reads, Array(3).fill([sample.real, sample.keys, 80000]));
  } finally { gateway.targets.delete(0); gateway.query = query; delete gateway.recorder; }
  const get = async path => (await fetch("http://127.0.0.1:" + gateway.port + "/json" + path)).json();
  const list = await get("/list");
  assert.deepEqual(await get(""), list);
  assert.deepEqual(list.map(x => x.type), ["page", "node"]);
  const version = await get("/version");
  assert.equal(version.webSocketDebuggerUrl, list[1].webSocketDebuggerUrl);
  assert.ok((await get("/protocol")).domains.some(d => d.domain === "NodeWorker"));
  const css = (await get("/protocol")).domains.find(d => d.domain === "CSS");
  assert.ok(css.commands.some(c => c.name === "getInlineStylesForNode"));
  const chrome = await client(t, list[0].webSocketDebuggerUrl);
  const ide = await client(t, version.webSocketDebuggerUrl);
  assert.equal((await chrome.call("Page.getResourceTree")).frameTree.frame.url, "file:///demo.ts");
  assert.equal((await ide.call("Target.getTargets")).targetInfos.length, 2);
  await chrome.call("Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await ide.call("NodeWorker.enable", { waitForDebuggerOnStart: true });
  await ide.call("Runtime.enable");
  const ready = thread => isolate(t, gateway, thread);
  const main = await ready(0);
  const created = m => m.method === "Runtime.executionContextCreated";
  const first = await ide.take(created);
  assert.equal((await main.read()).method, "Runtime.enable");
  assert.equal(main.buffered, 0);
  await ide.call("Runtime.runIfWaitingForDebugger");
  assert.deepEqual(await main.read(), runPacket);
  const worker = await ready(7);
  const attachment = await chrome.take(m => m.method === "Target.attachedToTarget");
  const node = await ide.take(m => m.method === "NodeWorker.attachedToWorker");
  assert.equal(node.params.waitingForDebugger, true);
  await chrome.call("Runtime.enable", {}, attachment.params.sessionId);
  assert.equal((await worker.read()).method, "Runtime.enable");
  assert.equal(worker.buffered, 0);
  await ide.call("NodeWorker.sendMessageToWorker", {
    sessionId: node.params.sessionId, message: JSON.stringify({ id: 42, method: "Runtime.runIfWaitingForDebugger" }),
  });
  assert.deepEqual(await worker.read(), runPacket);
  assert.equal(JSON.parse((await ide.take(m => m.method === "NodeWorker.receivedMessageFromWorker")).params.message).id, 42);
  worker.end();
  await ide.take(m => m.method === "NodeWorker.detachedFromWorker");
  await chrome.take(m => m.method === "Target.detachedFromTarget");
  gateway.restart();
  await ide.take(m => m.method === "Runtime.executionContextsCleared");
  await ready(0);
  assert.notEqual((await ide.take(created)).params.context.id, first.params.context.id);
  assert.ok(!ide.messages.some(m => m.method === "Runtime.executionContextDestroyed"));
  assert.ok((await ide.call("Browser.getVersion")).product);
});

test("inspection partitions both HIR and object caches", async () => {
  const { cacheVersions } = await import("../src/driver/cache/keys.ts");
  const input = { feSource: "f", llvmSource: "l", checker: "t", libllvm: "b", stdLibDts: "s", options: "o" };
  const plain = cacheVersions(input);
  assert.deepEqual(plain, cacheVersions(input, false));
  const inspect = cacheVersions(input, true);
  assert.notEqual(inspect.hir, plain.hir);
  assert.notEqual(inspect.obj, plain.obj);
  assert.equal(inspect.tir, plain.tir);
});

test("paused isolates defer transfer and suspend a live ACK without rereading", async () => {
  const { HotBarrier } = await import("../src/driver/inspector/hot.ts");
  const barrier = new HotBarrier();
  const ack = Promise.withResolvers();
  let reads = 0;
  const channel = barrier.channel({ read() { reads++; return ack.promise; } });
  let expired = false;
  const read = channel.read(100).then(result => { expired = result === undefined; return result; });
  barrier.set(1, true);
  barrier.set(2, true);
  let ready = false;
  const waiting = barrier.running().then(() => { ready = true; });
  barrier.set(1, false);
  await delay(150);
  assert.equal(ready, false);
  assert.equal(expired, false);
  barrier.set(2, false);
  await waiting;
  const receipt = { version: 1, type: "dev.hotReceipt", id: 7 };
  ack.resolve(receipt);
  assert.deepEqual(await read, receipt);
  assert.equal(reads, 1);
  assert.equal(await barrier.channel({ read: () => new Promise(() => {}) }).read(5), undefined);
});

test("an expired barrier read releases the inbox reader", async () => {
  const { HotBarrier, HotInbox } = await import("../src/driver/inspector/hot.ts");
  const inbox = new HotInbox();
  assert.equal(await new HotBarrier().channel(inbox).read(5), undefined);
  // The abandoned read must neither keep the channel busy nor swallow the next packet.
  const next = inbox.read();
  const packet = { version: 1, type: "dev.hotReceipt", id: 8 };
  inbox.push(packet);
  assert.deepEqual(await next, packet);
});

test("endpoint defaults, failed binds, and --inspect without a client", async t => {
  const { defaultEndpoint, parseEndpoint } = await import("../src/driver/inspector/endpoint.ts");
  assert.deepEqual(parseEndpoint(defaultEndpoint()), { host: "127.0.0.1", port: 0 });
  assert.deepEqual(parseEndpoint("tcp://[::1]:1234"), { host: "::1", port: 1234 });
  for (const endpoint of ["tcp://0.0.0.0:9229", "tcp://[::]:1", "tcp://host:1", "tcp://[::1]:65536",
    "tcp://127.0.0.1:0/path", "tcp://127.0.0.01:1", "tcp://[fe80::1%en0]:1"]) assert.throws(() => parseEndpoint(endpoint));
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "file:///app.ts", false, false);
  t.after(() => gateway.close());
  assert.equal(gateway.accepts("/page"), false);
  assert.equal(gateway.allowed("127.0.0.1:" + gateway.port, "https://example.org"), false);
  await assert.rejects(InspectorGateway.open(listenInspector, gateway.port, "tcp://127.0.0.1:0", "file:///b.ts", false, false), /EADDRINUSE/);
  const main = await isolate(t, gateway, 0);
  assert.deepEqual(await main.read(), runPacket);
});

test("profiling and object requests are routed to the owning isolate, even with duplicate ids", async () => {
  const gateway = await InspectorGateway.open(async () => ({ port: 0, endpoint: "", close: async () => {} }), 0, "", "", false, false);
  const requests = [], replies = [[], []];
  const child = gateway.child({ send: line => requests.push(line), close: assert.fail });
  child.message(hello(0));
  assert.deepEqual(requests.shift(), readyPacket);
  assert.deepEqual(requests.shift(), runPacket);
  const clients = replies.map(queue => gateway.client("/node", { send: line => queue.push(JSON.parse(line)), close() {} }));
  clients[0].message(JSON.stringify({ id: 1, method: "Profiler.start" }));
  clients[1].message(JSON.stringify({ id: 1, method: "Runtime.callFunctionOn", params: { objectId: "1", arguments: [{value: 12}] } }));
  assert.equal(requests.length, 2);
  const [a,b] = requests;
  assert.notEqual(a.id,b.id);
  assert.equal(b.params.arguments[0].value, 12);
  child.message({ version: 1, type: "dev.reply", id: b.id, owner: b.owner, result: { value: 42 } });
  assert.deepEqual(replies, [[],[{id:1,result:{value:42}}]]);
  child.closed();
  assert.ok(replies[0][0].error);
  await gateway.close();
});

const readyPacket = { version: 1, type: "dev.ready" };
const runPacket = { version: 1, type: "dev.run" };
const hello = thread => ({ version: 1, type: "dev.hello", role: "isolate", thread,
  name: thread ? "worker" : "main", url: "file:///demo.ts", hotEpoch: 0 });

async function isolate(t, gateway, thread) {
  const peer = await devClient(gateway.endpoint, gateway.key);
  t.after(() => peer.stream.destroy());
  peer.send(hello(thread));
  assert.deepEqual(await peer.read(), readyPacket);
  return peer;
}

test("dynamic workers inherit persistent breakpoints and exception policy before run", { timeout: 10000 }, async t => {
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "file:///demo.ts", false, false);
  t.after(() => gateway.close());
  const ide = await client(t, "ws://127.0.0.1:" + gateway.port + "/node");
  const main = await isolate(t, gateway, 0);
  assert.deepEqual(await main.read(), runPacket);
  async function control(method, params) {
    const call = ide.call(method, params);
    const request = await main.read();
    assert.equal(request.method, method);
    main.send({ version: 1, type: "dev.reply", id: request.id, owner: request.owner, result: {} });
    await call;
    return request;
  }
  const enable = await control("Debugger.enable", {});
  const policy = await control("Debugger.setPauseOnExceptions", { state: "all" });
  const breakpoint = await control("Debugger.setBreakpointByUrl", { url: "file:///demo.ts", lineNumber: 5 });
  const { breakpointId } = breakpoint.params;
  assert.ok(breakpointId);
  async function checkWorker(thread, expected) {
    const peer = await isolate(t, gateway, thread);
    for (const req of expected) {
      const msg = await peer.read();
      assert.equal(msg.type, "dev.command");
      assert.equal(msg.method, req.method);
      assert.deepEqual(msg.params, req.params);
      assert.equal(msg.owner, req.owner);
    }
    assert.deepEqual(await peer.read(), runPacket);
    return peer;
  }
  const worker = await checkWorker(31, [enable, policy, breakpoint]);
  await control("Debugger.removeBreakpoint", { breakpointId });
  const remove = await worker.read();
  assert.equal(remove.method, "Debugger.removeBreakpoint");
  assert.equal(remove.params.breakpointId, breakpointId);
  await checkWorker(32, [enable, policy]);
});

test("snapshot stream preserves split UTF-8 and rejects incomplete or repeated delivery", async () => {
  const { SnapshotStream } = await import("../src/driver/inspector/stream.ts");
  // a TypeError out of a broken accept is not a refusal
  const REFUSED = /invalid snapshot sequence/;
  const stream = new SnapshotStream();
  const received = [];
  const emit = (method, params) => received.push({ method, params });
  const accept = packet => stream.accept({ kind: "heapSnapshot", ...packet }, emit);
  const data = new TextEncoder().encode("a😀b");
  const first = { event: "chunk", offset: 0, data: data.subarray(0, 3) };
  const end = { event: "finished", bytes: data.length };
  accept(first);
  assert.throws(() => accept(first), REFUSED);
  assert.throws(() => accept(end), REFUSED);
  accept({ event: "progress", done: 1, total: 2 });
  assert.throws(() => accept({ event: "progress", done: 0, total: 2 }), REFUSED);
  accept({ event: "chunk", offset: 3, data: data.subarray(3) });
  accept(end);
  assert.equal(stream.finished, true);
  assert.deepEqual(received, [
    { method: "HeapProfiler.addHeapSnapshotChunk", params: { chunk: "a" } },
    { method: "HeapProfiler.reportHeapSnapshotProgress", params: { done: 1, total: 2 } },
    { method: "HeapProfiler.addHeapSnapshotChunk", params: { chunk: "😀b" } },
    { method: "HeapProfiler.reportHeapSnapshotProgress", params: { done: 2, total: 2, finished: true } },
  ]);
  assert.throws(() => accept(end), /invalid stream/);
  assert.throws(() => accept(first), /invalid stream/);
});

test("control socket requires the independent token and speaks JSON-RPC 2.0", { timeout: 10000 }, async t => {
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "file:///main.ts", false, false);
  t.after(() => gateway.close());
  gateway.inspect = false;
  assert.equal(gateway.accepts("/node"), false);
  assert.equal(gateway.accepts("/rpc/" + gateway.key), false);
  assert.equal(gateway.discovery("/json"), undefined);
  assert.match(gateway.controlToken, /^[a-f0-9]{64}$/);
  const socket = new WebSocket("ws://127.0.0.1:" + gateway.port + "/rpc/" + gateway.controlToken);
  t.after(() => socket.close());
  await once(socket, "open");
  async function reply(text) {
    const next = once(socket, "message");
    socket.send(text);
    return JSON.parse((await next)[0].data);
  }
  assert.equal((await reply("{")).error.code, -32700);
  assert.equal((await reply("[]")).error.code, -32600);
  const batch = await reply(JSON.stringify([
    { jsonrpc: "2.0", method: "Runtime.enable" },
    { jsonrpc: "2.0", method: "Lith.getStatus", id: "status" },
    { jsonrpc: "2.0", method: "Unknown.method", id: 0 },
    { jsonrpc: "2.0", method: "Target.getTargets", id: null },
  ]));
  assert.equal(batch.length, 3);
  assert.deepEqual(batch[0], { jsonrpc: "2.0", id: "status", result: { ...gateway.status, cursor: { x: -1, y: -1, source: "none", shape: "arrow", pressed: false } } });
  assert.equal(batch[1].error.code, -32601);
  assert.equal(batch[1].id, 0);
  assert.equal(batch[2].id, null);
  assert.equal(batch[2].result.targetInfos.length, 1);
});

test("worktree policy survives a short control connection, a new Worker and a restart", async () => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", false, false);
  function connect(thread) {
    const sent = [];
    const child = gateway.child({ send: frame => sent.push(frame), close() {} });
    child.message(hello(thread));
    return { sent, child };
  }
  const main = connect(0);
  const replies = [];
  const control = () => gateway.client("/rpc/secret", { send: m => replies.push(JSON.parse(m)), close() {} });
  const first = control();
  for (const [id, method, params] of [
    [1, "Debugger.setBreakpointByUrl", { url: "file:///worker.ts", lineNumber: 0 }],
    [2, "Debugger.setPauseOnExceptions", { state: "uncaught" }],
  ]) {
    first.message(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    const cmd = main.sent.at(-1);
    assert.equal(cmd.method, method);
    main.child.message({ version: 1, type: "dev.reply", id: cmd.id, owner: cmd.owner, result: {} });
    assert.equal(replies.at(-1).id, id);
  }
  first.closed();
  const worker = connect(12);
  const order = ["dev.ready", "Debugger.setPauseOnExceptions", "Debugger.setBreakpointByUrl", "dev.run"];
  assert.deepEqual(worker.sent.map(p => p.method ?? p.type), order);
  worker.child.message({ version: 1, type: "dev.event", owner: null, method: "Debugger.paused", params: {} });
  const second = control();
  second.message(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "Lith.getIsolates" }));
  assert.equal(replies.at(-1).result.activeIsolate, 12);
  second.message(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "Debugger.resume" }));
  assert.equal(worker.sent.at(-1).method, "Debugger.resume");
  second.closed();
  gateway.restart();
  assert.deepEqual(connect(0).sent.map(p => p.method ?? p.type), order);
  await gateway.close();
});

test("gateway recursively Base64-encodes nested bytes and reports -32603 on bigint replies without dropping the target", { timeout: 10000 }, async t => {
  const { encodeCbor, decodeCbor } = await import("../src/driver/hot-reload/dev-cbor.ts");
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "file:///demo.ts", false, false);
  t.after(() => gateway.close());
  const ide = await client(t, "ws://127.0.0.1:" + gateway.port + "/node");
  await ide.call("NodeWorker.enable", { waitForDebuggerOnStart: false });
  const main = await isolate(t, gateway, 0);
  assert.deepEqual(await main.read(), runPacket);

  // Nested bytes in dev.reply result (top-level and nested objects/arrays) and dev.event params.
  const nestedCall = ide.call("Lith.readMemory", { objectId: "1", length: 3 });
  const nestedCmd = await main.read();
  main.send({
    version: 1, type: "dev.reply", id: nestedCmd.id, owner: nestedCmd.owner,
    result: { data: Uint8Array.of(1, 2, 3), nested: { slice: Uint8Array.of(4, 5), list: [Uint8Array.of(6)] } },
  });
  assert.deepEqual(await nestedCall, { data: "AQID", nested: { slice: "BAU=", list: ["Bg=="] } });

  main.send({
    version: 1, type: "dev.event", owner: null, method: "Page.screencastFrame",
    params: { data: Uint8Array.of(7, 8), meta: { thumb: Uint8Array.of(9) } },
  });
  const ev = await ide.take(m => m.method === "Page.screencastFrame");
  assert.deepEqual(ev.params, { data: "Bwg=", meta: { thumb: "CQ==" } });

  // Nested bigint in dev.reply (result, error.data, unknown bigint error.code):
  // returns JSON-RPC -32603 and keeps the live CBOR TCP connection open for subsequent calls.
  // Reuse one connection so no disconnect command can race the next read.
  const socket = new WebSocket("ws://127.0.0.1:" + gateway.port + "/node");
  t.after(() => socket.close());
  await once(socket, "open");
  let reqId = 100;
  for (const bad of [
    { result: { nested: { big: 9007199254740992n } } },
    { result: { nested: { neg: -0x10000000000000000n } } },
    { error: { code: -32603, message: "boom", data: { nested: [0xffffffffffffffffn] } } },
    { error: { code: 0xffffffffffffffffn, message: "unknown" } },
  ]) {
    reqId++;
    const replyPromise = once(socket, "message").then(([e]) => JSON.parse(e.data));
    socket.send(JSON.stringify({ id: reqId, method: "Runtime.evaluate", params: { expression: "1" } }));
    const cmd = await main.read();
    main.send({ version: 1, type: "dev.reply", id: cmd.id, owner: cmd.owner, ...bad });
    const res = await replyPromise;
    assert.equal(res.id, reqId);
    assert.equal(res.result, undefined);
    assert.equal(res.error.code, -32603);
    assert.match(res.error.message, /Cannot encode bigint in CDP JSON/);
  }

  // Target connection is still alive after bigint reply errors.
  const okCall = ide.call("Runtime.evaluate", { expression: "2+2" });
  const okCmd = await main.read();
  main.send({ version: 1, type: "dev.reply", id: okCmd.id, owner: okCmd.owner, result: { value: 4 } });
  assert.deepEqual(await okCall, { value: 4 });

  // NodeWorker session also wraps -32603 error reply and Base64-encodes nested bytes.
  const worker = await isolate(t, gateway, 9);
  assert.deepEqual(await worker.read(), runPacket);
  const attached = await ide.take(m => m.method === "NodeWorker.attachedToWorker");
  const sid = attached.params.sessionId;
  await ide.call("NodeWorker.sendMessageToWorker", {
    sessionId: sid, message: JSON.stringify({ id: 55, method: "Runtime.evaluate", params: { expression: "w" } }),
  });
  const wCmd = await worker.read();
  worker.send({ version: 1, type: "dev.reply", id: wCmd.id, owner: wCmd.owner, result: { nested: { big: 9007199254740992n } } });
  const wReply = JSON.parse((await ide.take(m => m.method === "NodeWorker.receivedMessageFromWorker")).params.message);
  assert.equal(wReply.id, 55);
  assert.equal(wReply.error.code, -32603);
  assert.match(wReply.error.message, /Cannot encode bigint in CDP JSON/);

  // Flattened Target session and /rpc/ control socket handle nested bytes and bigint errors.
  const { targetInfos } = await ide.call("Target.getTargets");
  const { targetId } = targetInfos.find(info => info.type === "worker");
  const flat = (await ide.call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  const flatBytes = ide.call("Lith.readMemory", { objectId: "2", length: 2 }, flat);
  const fCmd = await worker.read();
  worker.send({ version: 1, type: "dev.reply", id: fCmd.id, owner: fCmd.owner, result: { deep: { bin: Uint8Array.of(10, 11) } } });
  assert.deepEqual(await flatBytes, { deep: { bin: "Cgs=" } });
  const flatSock = new WebSocket("ws://127.0.0.1:" + gateway.port + "/rpc/" + gateway.controlToken);
  t.after(() => flatSock.close());
  await once(flatSock, "open");
  const rpcReply = once(flatSock, "message").then(([e]) => JSON.parse(e.data));
  flatSock.send(JSON.stringify({ jsonrpc: "2.0", id: "big-req", method: "Runtime.evaluate", params: { expression: "1" } }));
  const rpcCmd = await main.read();
  main.send({ version: 1, type: "dev.reply", id: rpcCmd.id, owner: rpcCmd.owner, result: { nested: { big: 9007199254740992n } } });
  const rpcRes = await rpcReply;
  assert.equal(rpcRes.jsonrpc, "2.0");
  assert.equal(rpcRes.id, "big-req");
  assert.equal(rpcRes.error.code, -32603);
  assert.match(rpcRes.error.message, /Cannot encode bigint in CDP JSON/);

  // Unserializable dev.event fails before mutating target state or broadcasting.
  const mockGateway = await InspectorGateway.open(async () => ({ controlToken: "tok", close: async () => {} }), 0, "", "file:///e.ts", false, false);
  const child = mockGateway.child({ send() {}, close() {} });
  child.message(hello(0));
  const received = [];
  mockGateway.client("/node", { send: m => received.push(JSON.parse(m)), close() {} });
  assert.throws(
    () => child.message(decodeCbor(encodeCbor({ version: 1, type: "dev.event", owner: null, method: "Debugger.paused", params: { nested: { big: 9007199254740992n } } }))),
    { name: "TypeError", message: /Cannot encode bigint in CDP JSON/ },
  );
  assert.deepEqual(received, []);
  const ctrl = [];
  const c = mockGateway.client("/rpc/tok", { send: m => ctrl.push(JSON.parse(m)), close() {} });
  c.message(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "Lith.getIsolates" }));
  assert.equal(ctrl[0].result.isolates[0].state, "running");
  await mockGateway.close();
});

test("a restarted app hears again what each client had switched on", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", false, false);
  t.after(() => gateway.close());
  const connect = () => {
    const sent = [];
    const app = gateway.child({ send: frame => {
      sent.push(frame);
      if (frame.id > 0) app.message({ version: 1, type: "dev.reply", owner: frame.owner, id: frame.id,
        ...(frame.params.latency === "bad" ? { error: { code: -32602, message: "Invalid latency" } } : { result: {} }) });
    }, close() {} });
    app.message(hello(0));
    return sent;
  };
  let id = 0;
  const replies = [];
  const socket = () => {
    const c = gateway.client("/node", { send: m => replies.push(JSON.parse(m)), close() {} });
    return { ...c, call: (method, params = {}) => c.message(JSON.stringify({ id: ++id, method, params })) };
  };
  const chrome = socket(), ide = socket();
  // Before the app is there the request waits for it instead of failing.
  chrome.call("Network.enable");
  assert.deepEqual(replies, []);
  const first = connect();
  assert.ok(first.some(m => m.method === "Network.enable" && m.id > 0));
  chrome.call("Log.enable");
  chrome.call("Debugger.setAsyncCallStackDepth", { maxDepth: 32 });
  chrome.call("Network.emulateNetworkConditions", { offline: true });
  chrome.call("Debugger.setBreakpointsActive", { active: false });
  chrome.call("Debugger.setBreakpointsActive", { active: true });
  chrome.call("Debugger.enable");
  chrome.call("Debugger.setBreakpointByUrl", { url: "file:///entry.ts", lineNumber: 1 });
  chrome.call("Runtime.getHeapUsage");
  ide.call("Network.enable");
  ide.call("Network.overrideNetworkState", { offline: true });
  ide.call("Log.enable");
  ide.call("Network.disable");
  const owners = [first.find(m => m.method === "Network.enable").owner, first.at(-1).owner];
  gateway.restart();
  const again = () => connect().filter(m => m.type === "dev.command").map(m => [owners.indexOf(m.owner), m.method, m.params.active ?? m.params.maxDepth]);
  const expected = [[0, "Network.enable"], [0, "Log.enable"], [0, "Debugger.setAsyncCallStackDepth", 32], [0, "Network.emulateNetworkConditions"],
    [0, "Debugger.setBreakpointsActive", true], [1, "Log.enable"], [0, "Debugger.enable"], [0, "Debugger.setBreakpointByUrl"]].map(r => [r[0], r[1], r[2]]);
  assert.deepEqual(again(), expected);
  // A refused setting is not in force; of the settings of two clients the last one is
  const network = () => connect().filter(m => m.method === "Network.emulateNetworkConditions").map(m => m.params);
  ide.call("Network.emulateNetworkConditions", { offline: true, latency: 1 });
  ide.call("Network.emulateNetworkConditions", { offline: false, latency: "bad" });
  gateway.restart();
  assert.deepEqual(network(), [{ offline: true }, { offline: true, latency: 1 }]);
  chrome.call("Network.emulateNetworkConditions", { offline: false, latency: 0 });
  gateway.restart();
  assert.deepEqual(network(), [{ offline: true, latency: 1 }, { offline: false, latency: 0 }]);
  ide.call("Network.disable");
  chrome.closed();
  gateway.restart();
  assert.deepEqual(again(), [[1, "Log.enable", undefined]]);
});

test("the style sheets a client heard of end with the program", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", true, false);
  t.after(() => gateway.close());
  let command;
  const child = gateway.child({ send: m => { command = m; }, close() {} });
  child.message(hello(0));
  const sent = [[], []];
  const [one] = sent.map(packets => gateway.client("/page", { send: m => packets.push(JSON.parse(m)), close() {} }));
  one.message(JSON.stringify({ id: 1, method: "CSS.enable" }));
  child.message({ version: 1, type: "dev.event", owner: command.owner, method: "CSS.styleSheetAdded", params: { header: { styleSheetId: "s1" } } });
  gateway.restart();
  assert.deepEqual(sent[0].at(-1), { method: "CSS.styleSheetRemoved", params: { styleSheetId: "s1" } });
  assert.deepEqual(sent[1], []);
});

test("a page client gets an empty document while there is no UI, a node client the error", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", true, false);
  t.after(() => gateway.close());
  const packets = [];
  const ask = (path, id) => gateway.client(path, { send: m => packets.push(JSON.parse(m)), close() {} })
    .message(JSON.stringify({ id, method: "DOM.getDocument" }));
  const reply = async id => { await new Promise(setImmediate); return packets.find(p => p.id === id); };
  ask("/page", 1);
  assert.equal((await reply(1)).result.root.childNodeCount, 0);
  ask("/node", 2);
  assert.match((await reply(2)).error.message, /unavailable/);
  let command;
  const child = gateway.child({ send: m => { command = m; }, close() {} });
  child.message(hello(0));
  const answer = body => child.message({ version: 1, type: "dev.reply", id: command.id, owner: command.owner, ...body });
  ask("/page", 3);
  answer({ error: { code: -32002, message: "No UI on this target" } });
  assert.equal((await reply(3)).result.root.childNodeCount, 0);
  ask("/page", 4);
  answer({ result: { root: { childNodeCount: 1 } } });
  assert.equal((await reply(4)).result.root.childNodeCount, 1);
});

test("an app replaced while it was paused is resumed for its clients first", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", false, false);
  t.after(() => gateway.close());
  const child = gateway.child({ send() {}, close() {} });
  child.message(hello(0));
  const packets = [];
  gateway.client("/node", { send: m => packets.push(JSON.parse(m)), close() {} }).message(JSON.stringify({ id: 1, method: "Runtime.enable" }));
  child.message({ version: 1, type: "dev.event", owner: null, method: "Debugger.paused", params: { callFrames: [] } });
  packets.length = 0;
  gateway.restart();
  assert.deepEqual(packets.map(p => p.method), ["Debugger.resumed", "Runtime.executionContextsCleared"]);
});

test("a breakpoint by urlRegex, as VS Code sets it, finds its module now or when it arrives", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", false, false);
  t.after(() => gateway.close());
  const register = (...files) => gateway.registerImage(0, {
    sourceBytes: new Map(files.map(f => ["app:" + f, Buffer.from("1;")])), moduleFiles: new Map(files.map(f => ["app:" + f, { file: "/app/" + f }])) }, []);
  const sent = [], packets = [];
  register("a.ts");
  gateway.child({ send: m => sent.push(m), close() {} }).message(hello(0));
  const client = gateway.client("/node", { send: m => packets.push(JSON.parse(m)), close() {} });
  let id = 0;
  const set = urlRegex => {
    client.message(JSON.stringify({ id: ++id, method: "Debugger.setBreakpointByUrl", params: { urlRegex, lineNumber: 4 } }));
    return sent.at(-1).params;
  };
  assert.equal(set("^file:\\/\\/\\/app\\/a\\.ts($|\\?)|^\\/app\\/a\\.ts($|\\?)").url, "file:///app/a.ts");
  const late = set("app\\/b\\.ts($|\\?)");
  assert.equal(late.url, "");
  const { breakpointId } = late;
  sent.length = 0;
  register("a.ts", "b.ts");
  assert.deepEqual(sent.filter(m => m.method.startsWith("Debugger.")).map(m => [m.method, m.params.breakpointId, m.params.url]), [
    ["Debugger.removeBreakpoint", breakpointId, undefined], ["Debugger.setBreakpointByUrl", breakpointId, "file:///app/b.ts"]]);
  set("(");
  assert.equal(packets.at(-1).error.message, "Invalid urlRegex");
});

test("an eval call splits its arguments at the commas that separate them", async () => {
  const { splitArguments } = await import("../src/driver/inspector/eval-jit.ts");
  for (const [text, args] of [["", []], ['"a, b"', ['"a, b"']], ["[1,2], {a: 1, b: 2}", ["[1,2]", " {a: 1, b: 2}"]], ["'\\',', 2", ["'\\','", " 2"]],
    ["a)(b", undefined], ["f(1)", undefined], ["[1", undefined]]) assert.deepEqual(splitArguments(text), args, text);
});

test("step reports the locals that changed, not every object for its new handle", async () => {
  const { inspect } = await import("../src/driver/commands/inspect.ts");
  let reads = 0;
  const locals = () => ({ result: [{ name: "list", value: { type: "object", description: "Array(2)", objectId: "o" + ++reads } },
    { name: "n", value: { type: "number", value: reads > 1 ? 2 : 1 } }] });
  const call = async method => method === "Lith.getLocals" ? locals() : method === "Lith.getStack" ? { callFrames: [{ location: { scriptId: "1", lineNumber: 0 } }] }
    : method === "Debugger.getScriptSource" ? { scriptSource: "x" } : {};
  const out = await inspect({ call, waitPaused: async () => ({ target: { thread: 0 } }) }, ["step", "over"]);
  assert.deepEqual(out.changes.map(c => c.name), ["n"]);
});

test("what a target left out is a warning on the console of the client it was for", async t => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "secret", close: async () => {} }),
    0, "", "file:///entry.ts", true, false);
  t.after(() => gateway.close());
  let command;
  const child = gateway.child({ send: m => { command = m; }, close() {} });
  child.message(hello(0));
  const sent = [[], []];
  const [one] = sent.map(packets => gateway.client("/page", { send: m => packets.push(JSON.parse(m)), close() {} }));
  one.message(JSON.stringify({ id: 1, method: "Runtime.enable" }));
  child.message({ version: 1, type: "dev.lost", owner: command.owner, count: 7, what: "events" });
  const { method, params } = sent[0].at(-1);
  assert.equal(method, "Log.entryAdded");
  assert.deepEqual([params.entry.level, params.entry.text], ["warning", "7 events lost"]);
  assert.deepEqual(sent[1], []);
});
