import { project, attachTarget } from "./inspect-harness.mjs";
// Run with LITH_HOME pointing to a prefix with the inspect pair installed.
import assert from "node:assert/strict";
import { json } from "node:stream/consumers";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { getHeapSnapshot } from "node:v8";

// Only the statement at which a sample is due calls the debugger, so the loop has to be long to be stopped in.
const source = `class ProbeLeaf { marker = "唯一😀"; }
class ProbeRoot { retained = new ProbeLeaf(); data = [10, 20, 30, 40]; extra: ProbeLeaf[] = []; }
function fail(): void { throw new Error("caught"); }
function sampleHere(): void {
  const root = new ProbeRoot();
  try { fail(); } catch { console.log("armed"); }
  let n = 1500000000;
  while (n > 0) { n--; }
  root.extra.push(new ProbeLeaf());
  console.log("intact", root.retained.marker, root.data[2], root);
}
sampleHere();
setTimeout(() => {}, 4000);
`;

function load(snapshot, meta, resumed = false) {
  const { snapshot: header, nodes, edges, strings } = JSON.parse(snapshot);
  assert.deepEqual(header.meta, meta);
  const width = meta.node_fields.length, stride = meta.edge_fields.length;
  assert.equal(nodes.length, header.node_count * width);
  assert.equal(edges.length, header.edge_count * stride);
  const graph = new Map();
  let edge = 0;
  for (let i = 0; i < nodes.length; i += width) {
    const id = nodes[i + 2];
    assert.ok(!graph.has(id));
    const children = new Map();
    for (let n = nodes[i + 4]; n > 0; n--, edge += stride) {
      const target = edges[edge + 2];
      assert.ok(target >= 0 && target < nodes.length && target % width === 0);
      const kind = meta.edge_types[0][edges[edge]];
      const key = edges[edge + 1];
      children.set(kind === "element" ? key : strings[key], nodes[target + 2]);
    }
    graph.set(id, { name: strings[nodes[i + 1]], children });
  }
  assert.equal(edge, edges.length);
  const ids = name => [...graph].filter(([, n]) => n.name === name).map(([id]) => id);
  const [root] = ids("ProbeRoot");
  const leaf = graph.get(root)?.children.get("retained");
  if (!resumed) {
    assert.deepEqual(ids("ProbeLeaf"), [leaf]);
    assert.ok([...graph.get(ids("(Stack roots)")[0]).children.values()].includes(root));
  } else {
    const extra = graph.get(graph.get(root).children.get("extra"));
    assert.equal(ids("ProbeLeaf").length, 2);
    assert.deepEqual(new Set(ids("ProbeLeaf")), new Set([leaf, extra.children.get(0)]));
    assert.ok([...graph.get(ids("(Inspector handles)")[0]).children.values()].includes(root));
  }
  assert.equal(ids("ProbeRoot").length, 1);
  return root;
}

test("CDP stack-only graph survives ten snapshots, handles and CPU samples round trip", { timeout: 180000 }, async t => {
  const { entry } = project(t, "inspect-profile", source);
  const meta = (await json(getHeapSnapshot())).snapshot.meta;
  const chunks = [];
  const { call, event, until, exit, stdout, packets } = await attachTarget(t, entry, msg => {
    if (msg.method === "HeapProfiler.addHeapSnapshotChunk") return chunks.push(msg.params.chunk);
  });
  await call("Runtime.enable");
  await event("Runtime.executionContextCreated");
  await call("Log.enable");
  await call("Profiler.setSamplingInterval", { interval: 200 });
  await call("Profiler.start");
  await call("HeapProfiler.startSampling", { samplingInterval: 1 });
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => stdout().includes("armed"));
  await call("Debugger.pause");
  const paused = await event("Debugger.paused");
  assert.equal(paused.callFrames[0].functionName, "sampleHere");
  assert.ok(!paused.callFrames.some(f => f.functionName === "fail"));
  let root;
  for (let i = 0; i < 10; i++) {
    await call("HeapProfiler.takeHeapSnapshot", { reportProgress: true });
    const id = load(chunks.splice(0).join(""), meta);
    if (i === 0) root = id;
    assert.equal(id, root);
  }
  assert.match((await event("Log.entryAdded")).entry.text, /stack/);
  const heapObjectId = String(root);
  const group = { objectGroup: "test" };
  const { result } = await call("HeapProfiler.getObjectByHeapObjectId", { objectId: heapObjectId, ...group });
  await call("HeapProfiler.addInspectedHeapObject", { heapObjectId });
  const history = await call("Runtime.evaluate", { expression: "$0", ...group });
  assert.equal((await call("HeapProfiler.getHeapObjectId", {objectId: history.result.objectId})).heapSnapshotObjectId, heapObjectId);
  const props = async objectId => (await call("Runtime.getProperties", {objectId})).result;
  const data = (await props(result.objectId)).find(r => r.name === "data").value;
  const buckets = await call("Runtime.callFunctionOn", {objectId: data.objectId, returnByValue: true,
    functionDeclaration: "function packArrayRanges(fromIndex,toIndex,bucketThreshold){/* dense array */}",
    arguments: [{value: 0}, {value: 3}, {value: 2}]});
  assert.deepEqual(buckets.result.value.ranges, [[0,1,2],[2,3,2]]);
  const page = await call("Runtime.callFunctionOn", {objectId: data.objectId,
    functionDeclaration: "function fragment(from,to){const a={};for(let i=from;i<=to;i++)a[i]=this[i];return a}",
    arguments: [{value: 1}, {value: 2}]});
  assert.deepEqual((await props(page.result.objectId)).map(r => [r.name, r.value.value]), [["1",20],["2",30]]);
  await call("Runtime.releaseObjectGroup", group);
  const sampling = await call("HeapProfiler.stopSampling");
  assert.ok(sampling.profile.samples.length > 0);
  await call("Debugger.resume");
  await until(() => stdout().includes("intact"));
  // After the loop: on a busy machine the pause can come before the first sample that is due in it
  const { profile } = await call("Profiler.stop");
  assert.ok(profile.samples.length > 0);
  assert.equal(profile.samples.length, profile.timeDeltas.length);
  assert.ok(profile.nodes.some(n => n.callFrame.functionName === "sampleHere" && n.callFrame.lineNumber === 7 && n.callFrame.columnNumber === 2));
  assert.match(stdout(), /intact 唯一😀 30/);
  const consoleArgs = await until(() => packets.find(m => m.method === "Runtime.consoleAPICalled" && m.params.args[0].value === "intact")?.params.args);
  assert.equal(consoleArgs[3].className, "ProbeRoot");
  await call("HeapProfiler.collectGarbage");
  assert.ok((await props(consoleArgs[3].objectId)).some(p => p.name === "retained"));
  await call("HeapProfiler.takeHeapSnapshot");
  assert.equal(load(chunks.splice(0).join(""), meta, true), root);
  assert.deepEqual(await exit, [0, null]);
});

test("files of one name in two packages are two scripts, named by breakpoints and both profiles", { timeout: 180000 }, async t => {
  const { dir, entry } = project(t, "inspect-packages", `import { fromApp } from "./a.js";
import { fromLib } from "mylib";
// A heap profile has what is still there when it ends.
let kept: number[][] = [];
setInterval(() => { kept = [fromApp(3), fromLib(4)]; console.log("tick", kept.length); }, 20);
`, "app/src/main.ts");
  const put = (file, text) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
  const work = name => `export function ${name}(n: number): number[] {\n  let s = 1;\n  for (let i = 0; i < 300000; i++) s = (s * 3 + n) % 1000003;\n  return new Array<number>(2000).fill(s);\n}\n`;
  put("app/package.json", '{"name":"app","type":"module","dependencies":{"mylib":"*"}}');
  put("app/src/a.ts", work("fromApp"));
  put("mylib/package.json", '{"name":"mylib","type":"module","exports":"./src/a.ts"}');
  put("mylib/src/a.ts", work("fromLib"));
  mkdirSync(join(dir, "app/node_modules"));
  symlinkSync(join(dir, "mylib"), join(dir, "app/node_modules/mylib"));
  const { call, event, until, packets, stdout } = await attachTarget(t, entry);
  const files = { fromApp: join(dir, "app/src/a.ts"), fromLib: join(dir, "mylib/src/a.ts") };
  await call("Runtime.enable");
  await event("Runtime.executionContextCreated");
  await call("Debugger.enable");
  const scripts = () => packets.filter(m => m.method === "Debugger.scriptParsed").map(m => m.params);
  await until(() => scripts().filter(s => s.url.endsWith("/a.ts")).length === 2);
  const named = async (id, name) => {
    const script = scripts().find(s => s.scriptId === id);
    assert.equal(script?.url, pathToFileURL(files[name]).href);
    assert.equal((await call("Debugger.getScriptSource", { scriptId: id })).scriptSource, readFileSync(files[name], "utf8"));
  };
  const places = [];
  for (const name of ["fromApp", "fromLib"]) {
    const bp = await call("Debugger.setBreakpointByUrl", { url: pathToFileURL(files[name]).href, lineNumber: 1 });
    assert.equal(bp.locations.length, 1, name);
    await named(bp.locations[0].scriptId, name);
    places.push(bp.breakpointId);
  }
  for (const breakpointId of places) await call("Debugger.removeBreakpoint", { breakpointId });
  await call("Profiler.setSamplingInterval", { interval: 200 });
  await call("Profiler.start");
  await call("HeapProfiler.startSampling", { samplingInterval: 1024 });
  await call("Runtime.runIfWaitingForDebugger");
  await until(() => stdout().split("tick").length > 10);
  const { profile } = await call("Profiler.stop");
  const { profile: heap } = await call("HeapProfiler.stopSampling");
  const flat = node => [node, ...node.children.flatMap(flat)];
  for (const [kind, nodes] of [["cpu", profile.nodes], ["heap", flat(heap.head)]]) for (const name of ["fromApp", "fromLib"]) {
    const frames = nodes.map(n => n.callFrame).filter(f => f.functionName === name);
    assert.ok(frames.length > 0, kind + " " + name);
    for (const f of frames) {
      assert.equal(f.url, pathToFileURL(files[name]).href, kind);
      await named(f.scriptId, name);
    }
  }
});
