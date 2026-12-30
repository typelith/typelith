// INSP-2 end to end, headless Lapis under `lith dev --inspect-brk`: the stateless client is the real driver.
// Run from the repository root against a prefix with the inspect shard (LITH_HOME); NATIVE=1 selects a native dev process.
//   1. hover / click / drag through the INSP-1 commands, force a crash, `record dump` still returns the pre-crash frames
//      (from the session, and from disk once that has ended) and tags the click on a covered button DEAD_CLICK + OCCLUDED;
//   2. `record start --fps 12` on a 4 s colour transition: a frame at a quarter of its grid points or more, no duplicate frame, idle recorded;
//   3. `replay` reproduces the final tree.
import "../../host-node/src/ts-loader.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { until } from "../../../tools/inspector/inspector-client.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { probeDir, probeProject } from "../../../tools/inspector/probe-project.mjs";
import { decodePng } from "../src/driver/inspector/png.ts";
const { createNodeCliHost } = await import("../../host-node/src/cli-host.mjs");
const { runCli } = await import("../src/driver/cli.ts");

const page = spin => `import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { kill, pid } from "lith:process";
import { renderNativeTest } from "@lapisui/core/native-test";
function App() {
  return <View class="flex flex-col w-full h-full bg-white">
    ${spin ? '<View class="w-4 h-4 bg-green-500 animate-spin" />' : ""}
    <Button class="w-32 h-8 bg-gray-200 transition-colors duration-${spin ? 1000 : 4000} hover:bg-red-500"
      onClick={() => console.error("[probe] clicked")}><Text>Go</Text></Button>
    <View class="relative w-32 h-8">
      <Button class="w-32 h-8 bg-blue-300" onClick={() => console.error("[probe] covered")}><Text>Covered</Text></Button>
      <View class="absolute top-0 left-0 w-32 h-8" />
    </View>
    <Button class="w-32 h-8 bg-gray-300" onClick={() => { kill(pid, "SIGSEGV"); }}><Text>Crash</Text></Button>
  </View>;
}
const app = renderNativeTest(App, { width: 240, height: 180, mode: "vsync" });
async function loop() {
  let i = 0;
  for (;;) {
    await app.frameAsync();
    if (++i === 10) console.error("[probe] ready");
  }
}
void loop();
`;

async function launch(t, name, spin) {
  const dir = probeDir(name);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, type: "module",
    dependencies: { "@lapisui/core": "file:../.." }, lith: { macros: { "@lapisui/compiler": {} } } }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["main.tsx"] }));
  probeProject(dir);
  writeFileSync(join(dir, "main.tsx"), page(spin));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = nativeLith();
  const child = spawn(bin, ["dev", "--inspect-brk=0", "--project", project, "--jobs", "2"],
    { env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", data => { err += data; process.stderr.write(data); });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  });
  const cwd = join(dir, "nested");
  mkdirSync(cwd, { recursive: true });
  const host = { ...createNodeCliHost(), cwd: () => cwd };
  async function inspect(...argv) {
    let stdout = "", stderr = "";
    const rc = await runCli({ ...host, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } }, ["inspect", ...argv, "--json"]);
    assert.equal(rc, 0, argv.join(" ") + "\n" + stderr + stdout);
    return JSON.parse(stdout).result;
  }
  await until(t.signal, () => { assert.equal(child.exitCode, null, err); return existsSync(join(dir, ".lith/dev.json")); });
  await until(t.signal, async () => (await inspect("isolates")).isolates.some(i => i.thread === 0 && i.state === "waiting"));
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => err.includes("[probe] ready"));
  const find = async (role, name) => (await inspect("tree", "--box")).nodes.find(n => n.role === role && n.name.includes(name));
  return { dir, inspect, find, exited: exit, child, stderr: () => err, reported: marker => err.includes("[probe] " + marker) };
}

// Needs a prefix with the inspect shard (LITH_HOME), like tools/test/inspector-session.test.mjs; reported as skipped, with this reason, otherwise.
const skip = process.env.LITH_INSPECT_E2E === "1" ? false : "set LITH_INSPECT_E2E=1 and LITH_HOME (a prefix with the inspect shard)";
const files = (dir, sub) => readdirSync(join(dir, sub)).sort();
const longEdge = file => { const p = decodePng(readFileSync(file)); return Math.max(p.w, p.h); };
const traceOf = dir => readFileSync(join(dir, "trace.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));

test("the ring survives a crashed app: a dump returns the pre-crash interaction frames, live and from disk", { timeout: 360000, skip }, async t => {
  const app = await launch(t, "inspect-ring", true);
  const { inspect } = app;
  const go = await app.find("button", "Go");
  const [bx, by, bw] = go.box;
  await inspect("hover", go.ref);
  await inspect("click", go.ref);
  await until(t.signal, () => app.reported("clicked"));
  await inspect("drag", go.ref, Math.round(bx + bw + 20) + "," + Math.round(by), "--ms", "120");
  // A click on the covered button reaches the invisible overlay: the recorder must call it out.
  const covered = await app.find("button", "Covered");
  await inspect("click", covered.ref);
  // Live dump: frames, a sheet within 2048 px, trace and tape.
  const live = await inspect("record", "dump");
  assert.ok(live.frames >= 4, JSON.stringify(live));
  assert.ok(existsSync(join(live.dir, "tape.jsonl")));
  for (const sheet of live.sheets) assert.ok(longEdge(join(live.dir, sheet)) <= 2048);
  assert.ok(files(live.dir, "frames").every(f => /^\d{3}_\+\d{4,}ms_[A-Za-z0-9]+(-[A-Z_]+)?\.png$/.test(f)), files(live.dir, "frames").join());
  const rows = traceOf(live.dir);
  const covers = rows.filter(r => r.type === "step" && r.action === "click" && r.tags.includes("OCCLUDED"));
  assert.equal(covers.length, 1, "exactly the covered click is occluded");
  assert.deepEqual(covers[0].tags, ["DEAD_CLICK", "OCCLUDED"]);
  assert.ok(!rows.some(r => r.type === "step" && r.action === "click" && r.ref && r.tags.includes("DEAD_CLICK") && !r.tags.includes("OCCLUDED")), "the real click is not dead");
  // Force a crash. The session reports it and stays; the ring is already on disk.
  await inspect("click", (await app.find("button", "Crash")).ref).catch(() => undefined);
  await until(t.signal, () => app.stderr().includes('"code":"runtime_exit"'));
  const kept = await inspect("record", "dump");
  assert.equal(kept.offline, undefined, "the session is alive");
  assert.ok(kept.frames >= live.frames, "pre-crash frames survive: " + kept.frames + " vs " + live.frames);
  app.child.kill();
  await app.exited;
  const after = await inspect("record", "dump");
  assert.equal(after.offline, true, "no session is alive: read from disk");
  assert.ok(after.frames >= live.frames, "pre-crash frames survive: " + after.frames + " vs " + live.frames);
  const kinds = traceOf(after.dir).filter(r => r.type === "step").map(r => r.action);
  assert.deepEqual(kinds.slice(0, 3), ["hover", "click", "drag"]);
  for (const sheet of after.sheets) assert.ok(longEdge(join(after.dir, sheet)) <= 2048);
});

test("record start --fps 12 samples a transition on the vsync grid, writes no still frames; replay reproduces the tree", { timeout: 360000, skip }, async t => {
  const app = await launch(t, "inspect-motion", false);
  const { inspect } = app;
  const go = await app.find("button", "Go");
  const [bx, by] = go.box;
  const corner = [Math.round(bx) + 3, Math.round(by) + 3];
  const started = await inspect("record", "start", "--fps", "12");
  assert.equal(started.mode, "motion");
  await new Promise(r => setTimeout(r, 400));
  await inspect("hover", go.ref);
  // The 4 s colour transition runs to its end, then 2 s of stillness.
  const hovered = performance.now();
  let moved = false;
  await until(t.signal, async () => {
    const { motion } = await inspect("invoke", "Lith.frameStatus");
    moved ||= motion;
    return !motion && (moved || performance.now() - hovered > 5000);
  });
  await new Promise(r => setTimeout(r, 2000));
  const done = await inspect("record", "stop");
  assert.equal(done.recId, started.recId);
  const names = files(done.dir, "frames");
  const colours = names.map(n => { const p = decodePng(readFileSync(join(done.dir, "frames", n))); return [...p.data.subarray((corner[1] * p.w + corner[0]) * 4, (corner[1] * p.w + corner[0]) * 4 + 3)]; });
  const [first, last] = [colours[0], colours.at(-1)];
  assert.ok(last[0] > 200 && last[1] < 120, "ends hovered " + last);
  const between = colours.filter(c => c[1] < first[1] - 8 && c[1] > last[1] + 8);
  // 48 grid points. How many a busy machine reaches varies; a recorder that waits for the animation to end has none.
  assert.ok(between.length >= 12, "intermediate transition frames: " + JSON.stringify(colours) + " at ms " + JSON.stringify(traceOf(done.dir).filter(r => r.type === "frame").map(r => [Math.round(r.t), r.cost])) + " " + JSON.stringify(traceOf(done.dir).filter(r => r.type === "mark").map(r => [Math.round(r.t), r.note])));
  const bytes = names.map(n => readFileSync(join(done.dir, "frames", n)).toString("base64"));
  assert.equal(new Set(bytes).size, bytes.length, "no duplicate frame");
  assert.ok(done.idleMs >= 1500, "the still tail is a timeline row, not frames: " + done.idleMs);
  assert.ok(traceOf(done.dir).some(r => r.type === "idle"));
  assert.ok(longEdge(join(done.dir, "sheet_01.png")) <= 2048);
  assert.ok(existsSync(join(done.dir, "final-tree.txt")));
  // Replay: restart, play the tape, same final tree.
  const out = await inspect("replay", done.dir);
  assert.equal(out.replayed, out.of);
  assert.equal(out.sameTree, true, out.diff);
});

test("dev --inspect hot path keeps GATE disarmed in .ts and wakes frame_done on click without mouse move", { timeout: 360000, skip }, async t => {
  const dir = probeDir("inspect-perf");
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "inspect-perf", type: "module",
    dependencies: { "@lapisui/core": "file:../.." }, lith: { macros: { "@lapisui/compiler": {} } },
  }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["work.ts", "main.tsx"] }));
  probeProject(dir);
  writeFileSync(join(dir, "work.ts"), `function step(a: number, b: number): number { return (a + b) ^ (a >> 1); }
export function runHeavy(n: number): number {
  let acc = 1;
  for (let i = 0; i < n; i++) acc = step(acc, i);
  return acc;
}
`);
  writeFileSync(join(dir, "main.tsx"), `import { View, Text, Show } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { Button } from "@lapisui/primitives/button";
import { renderNativeTest } from "@lapisui/core/native-test";
import { runHeavy } from "./work.js";
const open = signal(false);
const result = signal(0);
let stopApp: (() => void) | undefined;
function App() {
  return <View class="flex flex-col w-full h-full bg-white p-2 gap-2">
    <Button class="w-32 h-8 bg-gray-200" onClick={() => { result.value = runHeavy(50000); open.value = true; }}>
      <Text>Trigger</Text>
    </Button>
    <Show when={open.value}>
      <View class="w-40 h-8 bg-blue-100"><Text>{"PopupReady:" + String(result.value)}</Text></View>
    </Show>
    <Button class="w-32 h-8 bg-gray-300" onClick={() => { stopApp?.(); }}>
      <Text>Quit</Text>
    </Button>
  </View>;
}
const app = renderNativeTest(App, { width: 240, height: 180, mode: "vsync" });
stopApp = () => app.stop();
async function loop() {
  let i = 0;
  try {
    while (!app.stopped) {
      await app.frameAsync();
      if (++i === 6) console.error("[probe] ready");
    }
  } catch {}
}
void loop();
`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = nativeLith();
  const child = spawn(bin, ["dev", "--inspect-brk=0", "--project", project, "--jobs", "2"],
    { env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference", LITH_INSPECT_STATS: "1" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", data => { err += data; process.stderr.write(data); });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  });
  const cwd = join(dir, "nested");
  mkdirSync(cwd, { recursive: true });
  const host = { ...createNodeCliHost(), cwd: () => cwd };
  async function inspect(...argv) {
    let stdout = "", stderr = "";
    const rc = await runCli({ ...host, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } }, ["inspect", ...argv, "--json"]);
    assert.equal(rc, 0, argv.join(" ") + "\n" + stderr + stdout);
    return JSON.parse(stdout).result;
  }
  await until(t.signal, () => { assert.equal(child.exitCode, null, err); return existsSync(join(dir, ".lith/dev.json")); });
  await until(t.signal, async () => (await inspect("isolates")).isolates.some(i => i.thread === 0 && i.state === "waiting"));
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => err.includes("[probe] ready"));

  // 1. `.tsx` creation-site source locations must remain intact.
  const beforeTree = await inspect("tree");
  assert.ok(beforeTree.nodes.some(n => String(n.source ?? "").includes("main.tsx:")), "missing .tsx source location in tree");

  // 2. Click Trigger (50,000 .ts calls + popup toggle) with NO subsequent mouse move.
  await inspect("click", "--role", "button", "--name", "Trigger");
  const afterTree = await inspect("tree");
  assert.ok(afterTree.nodes.some(n => String(n.name ?? "").includes("PopupReady:")), "popup did not render immediately after click without mouse move");

  // 3. Clean exit so Guard::drop emits deterministic [inspect-stats].
  await inspect("click", "--role", "button", "--name", "Quit").catch(() => undefined);
  await until(t.signal, () => err.includes("[inspect-stats]"));
  const m = err.match(/\[inspect-stats\] (\{[^\n]+\})/);
  assert.ok(m, "missing [inspect-stats] output:\n" + err);
  const stats = JSON.parse(m[1]);
  assert.ok(stats.pollFull <= 64, "GATE regressed to permanently armed in .ts: " + JSON.stringify(stats));
  assert.ok(stats.strDecode <= 600, "lith_inspect_push regressed to per-call UTF-16 decode: " + JSON.stringify(stats));
});
