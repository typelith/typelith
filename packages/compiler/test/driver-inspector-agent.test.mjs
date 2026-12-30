import assert from "node:assert/strict";
import { test } from "node:test";
import { InspectorGateway } from "../src/driver/inspector/gateway.ts";

async function session(t) {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "test", close: async () => {} }),
    0, "", "file:///entry.ts", true, false);
  t.after(() => gateway.close());
  gateway.captureLogs = true;
  const messages = [];
  const target = gateway.child({ send: msg => messages.push(msg), close() {} });
  target.message({ version: 1, type: "dev.hello", role: "isolate", thread: 0, hotEpoch: 0, name: "main", url: "" });
  const replies = [], told = [];
  const connect = () => gateway.client("/rpc/test", { send: text => { const p = JSON.parse(text); (p.method === "Lith.statusChanged" ? told : replies).push(p); }, close() {} });
  let client = connect(), id = 0;
  const request = (method, params = {}) => client.message(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
  const event = (method, params, owner = null) => target.message({ version: 1, type: "dev.event", owner, method, params });
  const respond = (method, result) => {
    const cmd = messages.at(-1);
    assert.equal(cmd.method, method);
    target.message({ version: 1, type: "dev.reply", owner: cmd.owner, id: cmd.id, result });
  };
  return { gateway, messages, target, request, replies, told, event, respond, reconnect() { client.closed(); client = connect(); } };
}

test("resident check waits for diagnostics, reload queues work, revision wait is interrupted by a pause", async t => {
  const { gateway, request, replies, event, messages } = await session(t);
  assert.equal(messages[1].owner, "logs");
  let hard;
  gateway.reload = value => { hard = value; };
  request("Lith.reload", { hard: true });
  assert.equal(hard, true);
  assert.equal(replies.pop().result.revision, 1);
  request("Lith.check");
  request("Lith.awaitRevision", { revision: 1 });
  assert.deepEqual(replies, []);
  const snapshot = { callFrames: [], reason: "other" };
  event("Debugger.paused", snapshot);
  assert.deepEqual(replies.shift().result, { state: "PAUSED", thread: 0, revision: 0, snapshot });
  gateway.status = { revision: 1, state: "error", diagnostics: [{ message: "bad" }] };
  assert.deepEqual(replies.pop().result, gateway.status);
  event("Runtime.consoleAPICalled", { type: "error", args: [{ value: "oops" }] }, "logs");
  request("Lith.getLogs", { sinceRevision: 1, level: "error" });
  const { logs } = replies.pop().result;
  assert.equal(logs.length, 2);
  assert.equal(logs[1].message, "oops");
  assert.equal(messages.at(-1).method, "Runtime.releaseObjectGroup");
});

test("resident check waits for an edit the running round did not read", async t => {
  const { gateway, request, replies } = await session(t);
  let current = false;
  gateway.sourcesCurrent = () => current;
  const settle = (revision, state) => { gateway.status = { revision, state, diagnostics: [] }; };
  settle(1, "building");
  request("Lith.check");
  settle(1, "apply");
  assert.deepEqual(replies, [], "that round began before the edit");
  settle(2, "building");
  assert.deepEqual(replies, []);
  settle(2, "error");
  assert.equal(replies.pop().result.revision, 2, "a round begun after the request answers it, whatever changed since");
  current = true;
  request("Lith.check");
  assert.equal(replies.pop().result.revision, 2);
});

test("resident check carries the dependencies of the session's rounds", async t => {
  const { gateway, request, replies } = await session(t);
  gateway.status = { revision: 1, state: "error", diagnostics: [] };
  const inputs = { watchedFiles: ["/a.ts"], missingCandidates: [], missingCandidateDirs: [] };
  gateway.inputs = () => inputs;
  const checked = { ok: false, diagnostics: [] };
  gateway.checked = () => checked;
  request("Lith.check");
  assert.deepEqual(replies.pop().result, { ...gateway.status, checked, inputs });
  request("Lith.awaitRevision", { revision: 1 });
  assert.deepEqual(replies.pop().result, gateway.status);
});

test("conditional hit count and local scope survive control reconnects; clearing removes runtime sites", async t => {
  const { request, replies, event, respond, reconnect, messages } = await session(t);
  request("Lith.setHitBreakpoint", { url: "file:///entry.ts", lineNumber: 1, condition: "x", hit: 2 });
  const { breakpointId } = messages.at(-1).params;
  respond("Debugger.setBreakpointByUrl", { breakpointId });
  reconnect();
  request("Lith.getBreakpoints");
  assert.equal(replies.pop().result.breakpoints[0].breakpointId, breakpointId);
  const callFrames = [{ callFrameId: "1", scopeChain: [{ type: "local", object: { objectId: "scope.1" } }] }];
  const snapshot = { callFrames, hitBreakpoints: [breakpointId], reason: "other" };
  event("Debugger.paused", { ...snapshot });
  assert.equal(messages.at(-1).method, "Debugger.resume");
  event("Debugger.resumed", {});
  request("Lith.getStack");
  assert.equal(replies.pop().error.code, -32003);
  event("Debugger.paused", snapshot);
  reconnect();
  request("Lith.getStack");
  assert.deepEqual(replies.pop().result, snapshot);
  request("Lith.getLocals", { depth: 2 });
  assert.equal(messages.at(-1).params.objectId, "scope.1");
  respond("Runtime.getProperties", { result: [{ name: "x", value: { objectId: "obj" } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.at(-1).params.objectId, "obj");
  respond("Runtime.getProperties", { result: [{ name: "n", value: { value: 42 } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.pop().result.result[0].children[0].value.value, 42);
  request("Lith.clearBreakpoints");
  assert.equal(messages.at(-1).method, "Debugger.removeBreakpoint");
  assert.deepEqual(replies.pop().result.breakpoints, []);
});

test("an edit that draws nothing does not hold the tree back", { timeout: 20000 }, async t => {
  const { gateway, request, replies, messages, target } = await session(t);
  let served = messages.length;
  // A window at rest: every frame status is the same frame.
  const pump = setInterval(() => {
    for (; served < messages.length; served++) {
      const { method, id, owner } = messages[served];
      const result = method === "Lith.frameStatus" ? { frame: 5 } : method === "DOM.getDocument" ? { root: { children: [] } } : undefined;
      if (result) target.message({ version: 1, type: "dev.reply", owner, id, result });
    }
  }, 1);
  t.after(() => clearInterval(pump));
  const tree = async () => {
    const begin = performance.now();
    request("Lith.getTree");
    while (!replies.length) {
      assert.ok(performance.now() - begin < 3000, "the tree never came");
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(replies.pop().result.tree, "");
    return performance.now() - begin;
  };
  await tree();
  let revision = 0;
  for (const state of ["unchanged", "rollback", "error"]) {
    gateway.status = { revision: ++revision, state: "building", diagnostics: [] };
    gateway.status = { revision, state, diagnostics: [] };
    assert.ok(await tree() < 500, state);
  }
  gateway.status = { revision: ++revision, state: "building", diagnostics: [] };
  gateway.status = { revision, state: "apply", diagnostics: [] };
  assert.ok(await tree() >= 900, "an applied edit gets its time to draw");
  assert.ok(await tree() < 500, "and only once");
});

test("the interaction that ends the app is recorded with its uncaught exception", async t => {
  const { gateway, request, replies, respond, event, target } = await session(t);
  const steps = [];
  gateway.recorder = { before: async () => {}, absorb() {}, mark() {}, close: async () => {}, step: s => steps.push(s) };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  request("Lith.interact", { action: "click", x: 3, y: 4 });
  respond("Lith.frameStatus", { frame: 5 });
  await turn();
  respond("DOM.getNodeForLocation", { backendNodeId: 8 });
  await turn();
  respond("Lith.interact", { frame: 6 });
  await turn();
  const exceptionDetails = { text: "Uncaught", exception: { type: "object", description: "RangeError: boom\n    at f (a.ts:1:2)" } };
  event("Runtime.exceptionThrown", { exceptionDetails }, "logs");
  target.closed();
  await turn();
  assert.equal(replies.at(-1).error.message, "Target exited");
  assert.deepEqual(steps.map(s => [s.action, s.exceptions()]), [["click", 1]]);
  request("Lith.getLogs", { level: "error" });
  assert.match(replies.pop().result.logs[0].message, /^Uncaught RangeError: boom/);
});

test("a tree command leaves no document behind; what a control client opened ends with the last one", async t => {
  const { gateway, messages, request, respond, reconnect } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  request("Lith.getTree");
  respond("Lith.frameStatus", { frame: 5 });
  await turn();
  assert.deepEqual(messages.at(-1).params, { depth: -1, once: true, roles: true });
  respond("DOM.getDocument", { root: { children: [] } });
  await turn();
  const ended = () => messages.filter(m => m.owner === "control" && m.method.endsWith(".disable")).map(m => m.method);
  const other = gateway.client("/rpc/test", { send() {}, close() {} });
  reconnect();
  assert.deepEqual(ended(), [], "another control client is still there");
  other.closed();
  assert.deepEqual(ended(), []);
  reconnect();
  assert.deepEqual(ended(), ["DOM.disable", "Overlay.disable"]);
});

test("a look that needs roles waits for the frame that brings them, but not for ever", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const root = { children: [{ backendNodeId: 1, localName: "view" }] };
  let after = 3;
  const asked = [];
  const query = async (method, { roles }) => {
    assert.equal(method, "DOM.getDocument");
    asked.push(roles);
    return roles && asked.length <= after ? { rolesPending: true } : { root };
  };
  assert.equal((await new Elements().handle(query, "Lith.getTree", {})).nodes.length, 1);
  assert.deepEqual(asked, [true, true, true, true]);
  // A program that draws no frame is shown without roles.
  after = Infinity;
  assert.equal((await new Elements().handle(query, "Lith.getTree", {})).nodes.length, 1);
  assert.equal(asked.at(-1), false);
});

test("the recorder keeps no roles alive: its lint asks for none, its last tree lets go of them", async t => {
  const { gateway, messages, respond, reconnect, request } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const probe = gateway.probe(gateway.targets.get(0));
  const look = async (work, roles) => {
    const from = messages.length, done = work();
    assert.equal(messages.at(-1).params.roles, roles);
    respond("DOM.getDocument", { root: { children: [] } });
    await done;
    await turn();
    return messages.slice(from).map(m => m.method);
  };
  assert.deepEqual(await look(() => probe.layout(), false), ["DOM.getDocument"]);
  assert.deepEqual(await look(() => probe.tree(), true), ["DOM.getDocument"], "the control client is there, and its leaving ends the look");
  gateway.clients.clear();
  assert.deepEqual(await look(() => probe.tree(), true), ["DOM.getDocument", "DOM.disable"]);
});

test("why a condition stopped the program is in the logs of `lith inspect`", async t => {
  const { request, replies, event, messages } = await session(t);
  assert.ok(messages.some(m => m.owner === "logs" && m.method === "Log.enable"));
  event("Log.entryAdded", { entry: { level: "warning", text: "Stopped at a.ts:3" } }, "logs");
  request("Lith.getLogs");
  assert.deepEqual(replies.pop().result.logs, [{ revision: 0, level: "warning", message: "Stopped at a.ts:3", thread: 0 }]);
});

test("element references follow backend ids and interaction waits for the presented scene", async t => {
  const { request, replies, respond, messages } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const a = { backendNodeId: 8, localName: "button", name: "Go" };
  const b = { backendNodeId: 5, localName: "input", name: "Find" };
  request("Lith.getTree");
  respond("Lith.frameStatus", { frame: 5 });
  await turn();
  respond("DOM.getDocument", { root: { children: [a, b] } });
  await turn();
  assert.match(replies.pop().result.tree, /@e1 button Go/);
  request("Lith.interact", { node: "@e1", action: "click" });
  respond("Lith.frameStatus", { frame: 5 });
  await turn();
  respond("DOM.getDocument", { root: { children: [b, a] } });
  await turn();
  // The recorder learns the click point and the node under it before the click goes out.
  respond("DOM.getBoxModel", { model: { content: [10, 20, 50, 20], width: 40, height: 10 } });
  await turn();
  assert.deepEqual(messages.at(-1).params, { x: 30, y: 25 });
  respond("DOM.getNodeForLocation", { backendNodeId: 8 });
  await turn();
  assert.equal(messages.at(-1).params.backendNodeId, 8);
  respond("Lith.interact", { frame: 6 });
  await turn();
  assert.deepEqual(replies, []);
  respond("Lith.frameStatus", { frame: 6 });
  await turn();
  assert.equal(replies.pop().result.frame, 6);
});

test("hover, move and drag go through the frame barrier; drag ends become window points", async t => {
  const { request, replies, respond, messages } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const a = { backendNodeId: 8, localName: "button", name: "Go" };
  const b = { backendNodeId: 5, localName: "input", name: "Find" };
  const cursor = { x: 3, y: 4, source: "virtual", shape: "pointer", pressed: false };
  // move needs no element table, but still waits for the first presented frame.
  request("Lith.interact", { action: "move", x: 12, y: 30 });
  respond("Lith.frameStatus", { frame: 5, cursor });
  await turn();
  assert.deepEqual(messages.at(-1).params, { x: 12, y: 30 });
  respond("DOM.getNodeForLocation", { backendNodeId: 5 });
  await turn();
  assert.deepEqual(messages.at(-1).params, { action: "move", x: 12, y: 30 });
  respond("Lith.interact", { frame: 6 });
  await turn();
  assert.deepEqual(replies, []);
  respond("Lith.frameStatus", { frame: 6, cursor });
  await turn();
  assert.equal(replies.pop().result.frame, 6);
  request("Lith.interact", { action: "hoverOut" });
  respond("Lith.frameStatus", { frame: 6, cursor });
  await turn();
  assert.equal(messages.at(-1).params.action, "hoverOut");
  respond("Lith.interact", { frame: 7 });
  await turn();
  respond("Lith.frameStatus", { frame: 7, cursor });
  await turn();
  replies.pop();
  // drag: @e1 resolves to the centre of its box, a point stays a point.
  request("Lith.interact", { action: "drag", from: { node: "@e1" }, to: { x: 90, y: 5 }, ms: 120 });
  respond("Lith.frameStatus", { frame: 7, cursor });
  await turn();
  respond("DOM.getDocument", { root: { children: [a, b] } });
  await turn();
  assert.equal(messages.at(-1).method, "DOM.getBoxModel");
  respond("DOM.getBoxModel", { model: { content: [10, 20, 50, 20], width: 40, height: 10 } });
  await turn();
  respond("DOM.getNodeForLocation", { backendNodeId: 8 });
  await turn();
  assert.deepEqual(messages.at(-1).params, { action: "drag", x1: 30, y1: 25, x2: 90, y2: 5, ms: 120 });
  respond("Lith.interact", { frame: 8 });
  await turn();
  respond("Lith.frameStatus", { frame: 8, cursor });
  await turn();
  assert.equal(replies.pop().result.frame, 8);
});

test("the tree and the status carry the cursor seen at the presented frame", async t => {
  const { request, replies, respond } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const cursor = { x: 1, y: 2, source: "real", shape: "ibeam", pressed: true };
  request("Lith.getTree");
  respond("Lith.frameStatus", { frame: 5, cursor });
  await turn();
  respond("DOM.getDocument", { root: { children: [] } });
  await turn();
  assert.deepEqual(replies.pop().result.cursor, cursor);
  request("Lith.getStatus");
  respond("Lith.frameStatus", { frame: 5, cursor });
  await turn();
  assert.deepEqual(replies.pop().result.cursor, cursor);
});


test("a raw key interaction goes straight to the target and is remembered as a tape step", async t => {
  const { request, replies, respond, messages } = await session(t);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  request("Lith.interact", { action: "key", kind: 20, id: 0x110000, flags: 0 });
  respond("Lith.frameStatus", { frame: 5 });
  await turn();
  assert.deepEqual(messages.at(-1).params, { action: "key", kind: 20, id: 0x110000, flags: 0 });
  respond("Lith.interact", { frame: 6 });
  await turn();
  respond("Lith.frameStatus", { frame: 6 });
  await turn();
  assert.equal(replies.pop().result.frame, 6);
});

test("layout lint respects computed scroll axes, including scrolled content and nested clips", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const elements = new Elements();
  const node = (backendNodeId, children = []) => ({ backendNodeId, localName: "view", nodeValue: "", children });
  const root = node(0, [{ ...node(1, [node(2, [node(3)])]), role: "scroll" }]);
  async function lint(mode, locks, content, inner = [0, 0, 10, 10]) {
    const boxes = [null, [0, 0, 200, 320], content, inner];
    const { issues } = await elements.handle(async (method, { backendNodeId: id }) => {
      if (method === "DOM.getDocument") return { root };
      if (method === "CSS.getComputedStyleForNode") return { computedStyle: [
        { name: "overflowY", value: String(id === 1 ? mode : 2) },
        { name: "overflowX", value: String(locks) },
      ] };
      assert.equal(method, "DOM.getBoxModel");
      const [x, y, width, height] = boxes[id];
      return { model: { content: [x, y], width, height } };
    }, "Lith.lintLayout", {});
    return issues.map(i => [i.code, i.ref, i.parent]);
  }
  const tall = [0, 0, 200, 400];
  const wide = [0, 0, 220, 320];
  const issue = [["overflow", "@e2", "@e1"]];
  assert.deepEqual(await lint(1, 1, tall), []);
  assert.deepEqual(await lint(1, 1, [0, -80, 200, 400]), []);
  assert.deepEqual(await lint(1, 1, wide), issue);
  assert.deepEqual(await lint(1, 2, tall), issue);
  assert.deepEqual(await lint(1, 2, wide), []);
  assert.deepEqual(await lint(2, 0, tall), issue);
  assert.deepEqual(await lint(0, 0, tall), issue);
  assert.deepEqual(await lint(1, 0, tall, [0, 390, 10, 20]), [["overflow", "@e3", "@e2"]]);
});

test("layout lint distinguishes the single-line field's panned text wrapper from clipped controls", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const elements = new Elements();
  async function lint(kind, box, child = "view") {
    const root = { children: [{ backendNodeId: 1, localName: kind, role: "input", children: [
      { backendNodeId: 2, localName: child, children: [{ backendNodeId: 3, localName: "", nodeType: 3, nodeValue: "渡口" }] },
    ] }] };
    return (await elements.handle(async (method, { backendNodeId }) => {
      if (method === "DOM.getDocument") return { root };
      if (method === "CSS.getComputedStyleForNode") return { computedStyle: [] };
      assert.equal(method, "DOM.getBoxModel");
      const [x, y, width, height] = backendNodeId === 1 ? [10, 10, 120, 40] : box;
      return { model: { content: [x, y], width, height } };
    }, "Lith.lintLayout", {})).issues.length;
  }
  assert.equal(await lint("input", [-50, 15, 110, 30]), 0);
  assert.equal(await lint("view", [-50, 15, 110, 30]), 1);
  assert.equal(await lint("input", [-50, 15, 110, 30], "button"), 1);
  assert.equal(await lint("input", [-50, 25, 110, 30]), 1);
  assert.equal(await lint("input", [30, 15, 110, 30]), 1);
});

test("box queries retry a transient presentation miss on the same handle and propagate stale geometry", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const elements = new Elements();
  const misses = [];
  const root = { children: [{ backendNodeId: 42, localName: "view" }] };
  const missing = { code: -32602, message: "Could not compute box model." };
  const disconnected = { code: -32002, message: "Target disconnected" };
  let reads = 0;
  async function tree() {
    return elements.handle(async (method, params) => {
      if (method === "DOM.getDocument") return { root };
      assert.equal(method, "DOM.getBoxModel");
      assert.deepEqual(params, { backendNodeId: 42 });
      reads++;
      if (misses.length) throw misses.shift();
      return { model: { content: [1, 2], width: 30, height: 40 } };
    }, "Lith.getTree", { box: true });
  }
  misses.push(missing);
  assert.deepEqual((await tree()).nodes[0].box, [1, 2, 30, 40]);
  assert.equal(reads, 2);
  misses.push(missing, missing);
  await assert.rejects(tree(), missing);
  assert.equal(reads, 4);
  misses.push(disconnected);
  await assert.rejects(tree(), disconnected);
  assert.equal(reads, 5);
});

test("settled lint reports a surviving button moving away from the click without overflow", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const elements = new Elements();
  let y = 720, id = 2;
  const query = async (method, { backendNodeId }) => {
    if (method === "DOM.getDocument") return { root: { children: [
      { backendNodeId: 1, localName: "view", children: [{ backendNodeId: id, role: "button", name: "Back" }] },
    ] } };
    if (method === "DOM.getNodeForLocation") return { backendNodeId: id };
    if (method === "Lith.interact") return { frame: 2 };
    assert.equal(method, "DOM.getBoxModel");
    return { model: backendNodeId === 1 ? { content: [0,0], width: 1280, height: 800 }
      : { content: [976,y], width: 50, height: 36 } };
  };
  const step = {};
  const click = () => elements.handle(query, "Lith.interact", { action: "click", role: "button", name: "Back" }, step);
  const lint = () => elements.handle(query, "Lith.lintLayout", {}, step);
  await click();
  y -= 96;
  assert.deepEqual(await lint(), { issues: [], shift: { ref: "@e2", from: [1001,738], to: [1001,642] } });
  await click();
  y += 1;
  assert.deepEqual(await lint(), { issues: [] });
  await click();
  id++;
  y += 80;
  assert.deepEqual(await lint(), { issues: [] });
});

test("a command whose request waits for a build hears when the build starts and ends; one that waits for nothing does not", async t => {
  const { gateway, request, replies, told } = await session(t);
  const set = (revision, state) => { gateway.status = { revision, state, diagnostics: [] }; };
  const states = () => told.splice(0).map(p => p.params.state);
  set(0, "ready");
  gateway.inspect = false;
  gateway.upgrade = async () => {};
  request("Debugger.enable");
  request("Lith.getIsolates");
  set(1, "building");
  set(1, "ready");
  assert.deepEqual(states(), []);
  // The breakpoint needs the debug image: the answer comes from the program that replaces this one.
  replies.length = 0;
  request("Debugger.setPauseOnExceptions", { state: "uncaught" });
  await new Promise(setImmediate); // the upgrade may fetch the inspected runtime
  assert.deepEqual([replies, states()], [[], []]);
  set(2, "building");
  assert.deepEqual(states(), ["building"]);
  set(2, "ready");
  assert.deepEqual(states(), ["ready"]);
});

test("a check that arrives during a build hears of that build at once", async t => {
  const { gateway, request, replies, told } = await session(t);
  gateway.status = { revision: 1, state: "building", diagnostics: [] };
  request("Lith.check");
  assert.deepEqual(told.map(p => p.params), [{ state: "building", revision: 1 }]);
  gateway.status = { revision: 1, state: "ready", diagnostics: [] };
  assert.equal(replies.pop().result.state, "ready");
});

test("a tape tells two controls of one role and name apart", async () => {
  const { Elements } = await import("../src/driver/inspector/agent.ts");
  const root = { children: [1, 2].map(id => ({ backendNodeId: id, localName: "view", role: "textbox", name: "Q" })) };
  const sent = [];
  const query = async (method, params) => method === "DOM.getDocument" ? { root } : (sent.push(params.backendNodeId), {});
  const elements = new Elements(), step = {};
  const [, second] = await (async () => { await elements.handle(query, "Lith.getTree", {}); return ["@e1", "@e2"]; })();
  await elements.handle(query, "Lith.interact", { action: "fill", node: second, value: "x" }, step);
  assert.deepEqual(step.done.params, { action: "fill", role: "textbox", name: "Q", nth: 1, value: "x" });
  await new Elements().handle(query, "Lith.interact", step.done.params, {});
  assert.deepEqual(sent, [2, 2]);
});
