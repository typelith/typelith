import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { TEMP } from "../lib/temp-dir.mjs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connect, until } from "../inspector/inspector-client.mjs";
import { work } from "../inspector/inspect-work.mjs";
import { probeDir, probeProject } from "../inspector/probe-project.mjs";
import { launchPage, startPage } from "../inspector/inspect-page.mjs";
import { attachTarget, project as sample } from "../inspector/inspect-harness.mjs";
import { checkResult } from "../inspector/cdp-schema.mjs";
import { protocol } from "../../packages/compiler/src/host/cdp.ts";
import { decodePng } from "../../packages/compiler/src/driver/inspector/png.ts";
import { nativeLith } from "../lib/native-lith.mjs";

// Run against a prefix. The stateless client is the driver in this process, already imported so
// check timing includes discovery, authentication, RPC and JSON, not Node boot.
const { createNodeCliHost } = await import("../../packages/host-node/src/cli-host.mjs");
const { runCli } = await import("../../packages/compiler/src/driver/cli.ts");


/** `counted`: the session runs the source of the driver in Node, and `work()` of the result is what it did since the call before. */
async function start(t, dir, options, counted = false) {
  const [bin, ...args] = counted ? [process.execPath, "--import", "./tools/inspector/inspect-work.mjs", "packages/compiler/test/support/driver-process.mjs"] : [nativeLith()];
  const child = spawn(bin, [...args, "dev", "--inspect-brk=0", ...options, "--jobs", "2"],
    { env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference", ...(counted && { LITH_REPORT_WORK: "1" }) },
      stdio: ["ignore", "ignore", "pipe", ...(counted ? ["ipc"] : [])] });
  let err = "";
  child.stderr.on("data", data => { err += data; process.stderr.write(data); });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  });
  const alive = () => {
    assert.equal(child.exitCode, null, err);
    assert.equal(child.signalCode, null, err);
  };
  const cwd = join(dir, "nested");
  mkdirSync(cwd, { recursive: true });
  const host = { ...createNodeCliHost(), cwd: () => cwd };
  const { connect: dial } = host.control;
  const rpc = { connected: 0, sent: [] };
  host.control = { ...host.control, connect(...how) {
    rpc.connected++;
    const channel = dial(...how);
    return { ...channel, send(text) { rpc.sent.push(JSON.parse(text).method); channel.send(text); } };
  } };
  async function command(...argv) {
    alive();
    let stdout = "", stderr = "";
    const rc = await runCli({ ...host, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } }, [...argv, "--json"]);
    assert.equal(rc, 0, argv.join(" ") + "\n" + stderr + stdout);
    const packet = JSON.parse(stdout);
    assert.equal(packet.schemaVersion, 1);
    assert.equal(packet.command, argv[0]);
    assert.equal(packet.status, 0);
    return packet.result;
  }
  const inspect = (...argv) => command("inspect", ...argv);
  const file = join(dir, ".lith/dev.json");
  await until(t.signal, () => { alive(); return existsSync(file) && JSON.parse(readFileSync(file, "utf8")).pid === child.pid; });
  await until(t.signal, async () => (await inspect("isolates")).isolates.some(i => i.thread === 0 && i.state === "waiting"));
  const sessionWork = async () => {
    const reply = once(child, "message", { signal: t.signal });
    child.send("work");
    return (await reply)[0];
  };
  return { inspect, command, rpc, work: sessionWork, session: JSON.parse(readFileSync(file, "utf8")), reported: marker => { alive(); return err.includes("[probe] " + marker); }, written: () => { alive(); return err; } };
}

const source = `function twice(n: number): number {
  const value = n * 2;
  return value + 1;
}
console.log("ready", twice(4));
setInterval(() => console.log("tick", twice(7)), 200);
`;

// The daily step warm-check asks the native lith and compares the time with that of a cold check beside it, so a slow machine slows both.
// It finds a wait of 50 ms in the native host as long as a cold check takes less than 20 s, on macOS 10 s. Everywhere else the work is counted, in the driver's source.
const CLOCK = process.env.LITH_WARM_CHECK_CLOCK === "1";
// A Mac needs less time for the cold check (3.2 s, and 7.1 ms for the warm one, where Linux had 5.6 s and 4 ms).
const PART = process.platform === "darwin" ? 200 : 400;

test("stateless debugger, warm check and concurrent Git worktrees", { timeout: 240000 }, async t => {
  const counted = !CLOCK;
  const base = mkdtempSync(join(TEMP, "inspect-session-"));
  const a = join(base, "a"), b = join(base, "b");
  execFileSync("git", ["init", "-q", a]);
  execFileSync("git", ["-C", a, "worktree", "add", "--orphan", "-b", "second", b]);
  for (const dir of [a, b]) {
    writeFileSync(join(dir, "package.json"), '{"name":"same-project","type":"module","main":"app.ts"}');
    writeFileSync(join(dir, "app.ts"), source);
  }
  // A discovery file that others could read, left by an earlier session, is not what the next one leaves (POSIX modes).
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  mkdirSync(join(b, ".lith"));
  writeFileSync(join(b, ".lith/dev.json"), "{}", { mode: 0o644 });
  const both = Promise.all([a, b].map(dir => start(t, dir, [join(dir, "app.ts")], counted)));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [first, second] = await both;
  const { inspect, command } = first;
  if (process.platform !== "win32") for (const dir of [a, b]) {
    assert.equal(statSync(join(dir, ".lith/dev.json")).mode & 0o077, 0, "others can read the control token");
    assert.equal(statSync(join(dir, ".lith")).mode & 0o077, 0, "others can read what the session records");
  }
  assert.notEqual(first.session.pid, second.session.pid);
  assert.notEqual(first.session.port, second.session.port);
  assert.ok(first.session.controlToken !== second.session.controlToken);
  assert.equal((await inspect("status")).revision, 0);
  assert.equal((await inspect("isolate", "0")).activeIsolate, 0);
  assert.equal((await inspect("invoke", "-i", "0", "Browser.getVersion")).product, "Lith/1.0");
  const point = await inspect("break", "../app.ts:2");
  assert.equal(point.locations[0].lineNumber, 1);
  assert.ok((await inspect("break", "list")).breakpoints.some(b => b.breakpointId === point.breakpointId));
  assert.ok((await second.inspect("break", "list")).breakpoints.length === 0);
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  assert.equal((await inspect("wait", "--paused")).target.thread, 0);
  assert.equal((await inspect("stack")).callFrames[0].location.lineNumber, 1);
  assert.ok((await inspect("locals", "--frame", "0")).result.some(v => v.name === "n"));
  const mem = await inspect("mem", "n", "--len", "8");
  assert.ok(mem.storage && Buffer.from(mem.data, "base64").length > 0);
  assert.equal((await inspect("eval", "n + 1")).result.value, 5);
  await inspect("break", "rm", point.breakpointId);
  assert.match(mem.dump[0], /^00000000  [a-f0-9]{2}/);
  const stopped = await inspect("step", "over");
  assert.equal(stopped.state, "PAUSED");
  assert.ok(stopped.source.some(line => line.includes("return value")));
  assert.ok(Array.isArray(stopped.changes));
  assert.equal((await inspect("stack")).callFrames[0].location.lineNumber, 2);
  await inspect("resume");
  await until(t.signal, async () => (await inspect("isolates")).isolates[0].state === "running");
  await inspect("pause", "--all");
  assert.equal((await inspect("wait", "--paused")).state, "PAUSED");
  await inspect("resume", "--all");
  assert.equal((await second.inspect("isolates")).isolates[0].state, "waiting");
  const samples = [], cold = [], sessions = [], clients = [];
  for (let i = 0; i < 55; i++) {
    if (CLOCK && i % 18 === 5) { // between the warm ones, so that both meet the same machine
      const begin = performance.now();
      execFileSync(nativeLith(), ["check", join(a, "app.ts"), "--no-cache", "--jobs", "2"], { stdio: "ignore" });
      cold.push(performance.now() - begin);
    }
    if (counted) await first.work();
    work();
    Object.assign(first.rpc, { connected: 0, sent: [] });
    const begin = performance.now();
    const result = await command("check", join(a, "app.ts"));
    const ms = performance.now() - begin;
    assert.equal(result.resident, true);
    clients.push({ connected: first.rpc.connected, sent: first.rpc.sent, asked: work() });
    if (counted) sessions.push(await first.work());
    if (i >= 5) samples.push(ms);
  }
  samples.sort((x, y) => x - y);
  console.log("warm runCli check ms", { n: samples.length, min: samples[0], p50: samples[24], p95: samples[47], max: samples.at(-1) });
  if (CLOCK) {
    cold.sort((x, y) => x - y);
    console.log("cold lith check ms", cold, "warm part of it", samples[24] / cold[1]);
    assert.ok(samples[24] < cold[1] / PART, `a warm check takes ${samples[24]} ms, more than 1/${PART} of a cold one, ${cold[1]} ms`);
  }
  // The first check may load modules. One of the others may meet work of the session's own, so most of them have to agree.
  const usual = list => {
    const rows = list.slice(5).map(row => JSON.stringify(row).replaceAll(JSON.stringify(a).slice(1, -1), "<a>")).sort();
    assert.equal(rows[12], rows[37], "the warm checks do not all do the same");
    return JSON.parse(rows[24]);
  };
  const client = usual(clients);
  console.log("warm check work", JSON.stringify({ client, session: counted ? usual(sessions) : "not counted" }));
  // One question to the session, which answers with the diagnostics of its last round: the checker is not asked, nothing is compiled.
  assert.deepEqual([client.connected, client.sent], [1, ["Lith.check"]]);
  assert.deepEqual(client.asked.filter(call => call.startsWith("wait ")), []); // the session's own are none of `own` below
  if (counted) {
    // It reads each source of the user once, to see that nothing was saved since that round, and the project's own files, to see
    // that the answer still holds: the package.json for the root and for the settings, the native manifest if there is one.
    const asked = usual(sessions);
    assert.deepEqual(asked.filter(call => call.startsWith("readFileSync ")).sort(),
      ["readFileSync <a>/app.ts", "readFileSync <a>/package.json", "readFileSync <a>/package.json"]);
    const own = ["<a>", "<a>/app.ts", "<a>/package.json", "<a>/lith-native.json"];
    assert.deepEqual(asked.filter(call => !own.includes(call.slice(call.indexOf(" ") + 1))), []);
    assert.ok(asked.length <= 22, "a warm check asked the file system " + asked.length + " times");
  }
  await inspect("reload");
  assert.ok((await inspect("wait", "--rev", "1")).revision >= 1);
  assert.equal((await second.inspect("status")).revision, 0);
  assert.ok(Array.isArray((await inspect("logs", "--since-rev", "0")).logs));
});

const page = `import { View, Input, Text, Scroll, a11y } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { renderNativeTest } from "@lapisui/core/native-test";
function App() {
  return <View class="flex flex-col w-full h-full bg-white">
    <Button class="w-32 h-8" onClick={() => console.error("[probe] clicked")}><Text>Go</Text></Button>
    <Input class="w-32 h-8" placeholder="Search" use={[a11y({ label: "Query" })]}
      onInput={e => console.error("[probe] input=" + e.currentTarget.value)}
      onKeyDown={e => console.error("[probe] key=" + e.key)} />
    <Scroll class="h-8 w-16" onScroll={() => console.error("[probe] scrolled")}><View class="h-40 w-16 bg-green-500" /></Scroll>
  </View>;
}
const app = renderNativeTest(App, { width: 200, height: 160, mode: "vsync" });
async function loop() {
  let i = 0;
  for (;;) {
    await app.frameAsync();
    if (++i === 10) console.error("[probe] ready");
  }
}
void loop();
`;
test("headless UI inspection, capture and interaction via CLI", { timeout: 300000 }, async t => {
  const dir = probeDir("inspect-session");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "inspect-session", type: "module",
    dependencies: { "@lapisui/core": "file:../.." }, lith: { macros: { "@lapisui/compiler": {} } } }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["main.tsx"] }));
  // The page reads renderer internals (@lapisui/core/native, @lapisui/core/native-test), which is sealed from apps.
  probeProject(dir);
  writeFileSync(join(dir, "main.tsx"), page);
  const startup = start(t, dir, ["--project", project]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { inspect, reported } = await startup;
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => reported("ready"));
  const { nodes } = await inspect("tree", "--box");
  const ref = role => {
    const n = nodes.find(n => n.role === role);
    assert.match(n?.ref ?? "", /^@e\d+$/, JSON.stringify(nodes));
    return n.ref;
  };
  assert.ok(Array.isArray((await inspect("lint")).issues));
  const path = join(dir, "app.png");
  await inspect("shot", "-o", path);
  const png = readFileSync(path);
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.ok(png.readUInt32BE(16) >= 200);
  const cropped = await inspect("shot", "--node", ref("button"));
  const button = Buffer.from(cropped.data, "base64");
  assert.ok(button.readUInt32BE(16) > 0 && button.readUInt32BE(16) < png.readUInt32BE(16));
  await inspect("click", ref("button"));
  await inspect("fill", ref("input"), "hello");
  await inspect("press", ref("input"), "Enter");
  await inspect("scroll", ref("scroll"), "32");
  const markers = ["clicked", "input=hello", "key=Enter", "scrolled"];
  await until(AbortSignal.any([t.signal, AbortSignal.timeout(5000)]), () => markers.every(reported));
});

// Roles and names cost as much as the rest of a frame. The page reports when it starts and stops keeping them.
const rolesPage = `import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { accessibility, renderNativeTest } from "@lapisui/core/native-test";
const app = renderNativeTest(() => <View class="flex flex-col w-full h-full bg-white">
  <Button class="w-32 h-8" onClick={() => console.error("[probe] clicked")}><Text>Go</Text></Button>
</View>, { width: 200, height: 160, mode: "vsync" });
async function loop() {
  let i = 0, was = false;
  for (;;) {
    await app.frameAsync();
    const { active } = accessibility();
    if (active !== was) console.error("[probe] roles=" + (was = active) + ";");
    if (++i === 10) console.error("[probe] ready");
  }
}
void loop();
`;
test("a program keeps roles only while a client reads them, whichever way it came", { timeout: 300000 }, async t => {
  const dir = probeDir("inspect-roles");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "inspect-roles", type: "module",
    dependencies: { "@lapisui/core": "file:../.." }, lith: { macros: { "@lapisui/compiler": {} } } }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["main.tsx"] }));
  probeProject(dir);
  writeFileSync(join(dir, "main.tsx"), rolesPage);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { inspect, reported, written, session } = await start(t, dir, ["--project", project]);
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => reported("ready"));
  const seen = () => [...written().matchAll(/\[probe\] roles=(\w+);/g)].map(m => m[1] === "true");
  assert.deepEqual(seen(), [], "nobody looked yet");
  let looks = 0;
  const became = async on => {
    if (on) looks++;
    const expected = Array.from({ length: looks * 2 - Number(on) }, (_, i) => i % 2 === 0);
    await until(t.signal, () => seen().length >= expected.length);
    assert.deepEqual(seen(), expected);
  };
  // The first look has the roles already.
  const { nodes } = await inspect("tree");
  assert.ok(nodes.some(n => n.role === "button" && n.name === "Go"), JSON.stringify(nodes));
  await became(true);
  await became(false);
  await inspect("click", "--role", "button", "--name", "Go");
  await until(t.signal, () => reported("clicked"));
  await became(true);
  await became(false);
  // The recorder lints after the click, when nobody is connected. The dump waits for that and reads the tree once.
  const { dir: record } = await inspect("record", "dump");
  await became(true);
  await became(false);
  assert.match(readFileSync(join(record, "final-tree.txt"), "utf8"), /button Go/);
  // DevTools
  const page = "ws://127.0.0.1:" + session.port + "/page";
  const c = await connect(page, t.signal);
  await c.call("DOM.enable");
  await became(true);
  await c.call("DOM.disable");
  await became(false);
  await c.call("DOM.getDocument", { depth: 1 });
  await became(true);
  c.close();
  await became(false);
});

const pointerPage = `import { View, Text } from "@lapisui/core";
import { Tooltip, Menu } from "@lapisui/primitives";
import { Button } from "@lapisui/primitives/button";
import { renderNativeTest } from "@lapisui/core/native-test";
function App() {
  return <View class="flex flex-col w-full h-full bg-white"
    onPointerDown={() => console.error("[probe] down-root")} onPointerUp={() => console.error("[probe] up-root")}>
    <Button class="w-32 h-8 bg-gray-200 hover:bg-red-500 cursor-pointer"
      onPointerEnter={() => console.error("[probe] enter-button")} onPointerLeave={() => console.error("[probe] leave-button")}
      onPointerDown={() => console.error("[probe] down-button")}><Text>Hover</Text></Button>
    <Tooltip class="w-32 h-8 bg-gray-300" delay={0} content={<Text>Tip text</Text>}>Hint</Tooltip>
    <Menu>
      <Menu.Trigger class="w-32 h-8 bg-gray-300">File</Menu.Trigger>
      <Menu.Content class="w-40 bg-white">
        <Menu.Item>New</Menu.Item>
        <Menu.Sub>
          <Menu.SubTrigger>More</Menu.SubTrigger>
          <Menu.SubContent class="w-40 bg-white"><Menu.Item>Deep</Menu.Item></Menu.SubContent>
        </Menu.Sub>
      </Menu.Content>
    </Menu>
  </View>;
}
const app = renderNativeTest(App, { width: 320, height: 240, mode: "vsync" });
async function loop() {
  let i = 0;
  for (;;) {
    await app.frameAsync();
    if (++i === 10) console.error("[probe] ready");
  }
}
void loop();
`;
// RGBA of one pixel of the PNG the compositor writes (stored zlib blocks, filter 0, non-premultiplied).
const rasters = new WeakMap(); // one decode for the many pixels read of a screenshot
function pixel(png, x, y) {
  if (!rasters.has(png)) rasters.set(png, decodePng(png));
  const { w, data } = rasters.get(png), at = (y * w + x) * 4;
  return [...data.subarray(at, at + 4)];
}
test("hover, move and drag drive hover styles, Tooltip, Menu, the cursor and its screenshot icon", { timeout: 300000 }, async t => {
  const dir = probeDir("inspect-pointer");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "inspect-pointer", type: "module",
    dependencies: { "@lapisui/core": "file:../.." }, lith: { macros: { "@lapisui/compiler": {} } } }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["main.tsx"] }));
  probeProject(dir);
  writeFileSync(join(dir, "main.tsx"), pointerPage);
  const startup = start(t, dir, ["--project", project]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { inspect, reported } = await startup;
  await inspect("invoke", "Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => reported("ready"));
  const soon = marker => until(AbortSignal.any([t.signal, AbortSignal.timeout(5000)]), () => reported(marker));
  const find = async (role, name) => {
    const { nodes } = await inspect("tree", "--box");
    return nodes.find(n => n.role === role && n.name.includes(name));
  };
  const shot = async (name, ...flags) => {
    const path = join(dir, name + ".png");
    await inspect("shot", "-o", path, ...flags);
    return readFileSync(path);
  };
  const button = await find("button", "Hover");
  assert.ok(button, "the Hover button is in the tree");
  const [bx, by, bw, bh] = button.box;
  const centre = [Math.round(bx + bw / 2), Math.round(by + bh / 2)];
  // No pointer at all yet: nothing is drawn and the cursor is "none".
  assert.equal((await inspect("status")).cursor.source, "none");
  const idle = await shot("idle", "--no-cursor");
  // A corner of the button: no glyph and no cursor icon (it hangs down-right of the pointer).
  const corner = [Math.round(bx) + 3, Math.round(by) + 3];
  const plain = pixel(idle, ...corner);
  // hover: PointerEnter, hover:bg-red-500, and the pointer shape of the node under it.
  await inspect("hover", button.ref);
  await soon("enter-button");
  const red = pixel(await shot("hovered", "--no-cursor"), ...corner);
  assert.ok(red[0] > 200 && red[1] < 120, "hover: style applied " + red + " (was " + plain + ")");
  const status = (await inspect("status")).cursor;
  assert.deepEqual([status.source, status.shape, status.pressed], ["virtual", "pointer", false]);
  assert.ok(Math.abs(status.x - centre[0]) <= 1 && Math.abs(status.y - centre[1]) <= 1, JSON.stringify(status));
  assert.equal((await inspect("tree")).cursor.source, "virtual");
  // The icon is painted after readback; --no-cursor leaves pixels alone.
  const withCursor = await shot("with-cursor");
  assert.notDeepEqual(withCursor, await shot("without-cursor", "--no-cursor"));
  // Device scale does not matter: somewhere under the pointer there are pure white (fill) and pure black (outline) pixels.
  const around = [];
  for (let dy = 0; dy < 40; dy++) for (let dx = 0; dx < 40; dx++) around.push(pixel(withCursor, centre[0] + dx, centre[1] + dy).join());
  assert.ok(around.includes("255,255,255,255") && around.includes("0,0,0,255"), "cursor icon fill and outline are painted");
  await inspect("hover", "--out");
  await soon("leave-button");
  assert.deepEqual(pixel(await shot("left", "--no-cursor"), ...corner), plain);
  const out = (await inspect("status")).cursor;
  assert.deepEqual([out.source, out.pressed], ["none", false]);
  assert.deepEqual(await shot("out"), await shot("out-bare", "--no-cursor"));
  // Tooltip (delay 0) opens on hover and closes when the pointer leaves.
  const hint = await find("button", "Hint");
  await inspect("hover", hint.ref);
  await until(t.signal, async () => (await inspect("tree", "--a11y")).nodes.some(n => n.role === "tooltip" && n.name === "Tip text"));
  await inspect("hover", "--out");
  await until(t.signal, async () => !(await inspect("tree", "--a11y")).nodes.some(n => n.role === "tooltip"));
  // Menu: a click opens it, hovering the sub trigger opens the sub menu.
  await inspect("click", (await find("button", "File")).ref);
  await until(t.signal, async () => (await inspect("tree", "--a11y")).nodes.some(n => n.role === "menuitem" && n.name === "More"));
  await inspect("hover", "--role", "menuitem", "--name", "More");
  await until(t.signal, async () => (await inspect("tree", "--a11y")).nodes.some(n => n.role === "menuitem" && n.name === "Deep"));
  await inspect("hover", "--out");
  // move: exact coordinates, no element needed (the empty corner has the default arrow, the button above has cursor-pointer).
  await inspect("move", "300", "230");
  const moved = (await inspect("status")).cursor;
  assert.deepEqual([moved.source, moved.x, moved.y, moved.shape], ["virtual", 300, 230, "arrow"]);
  // drag: press, sampled moves and release reach T1 as pointer events and leave the cursor released.
  await inspect("drag", button.ref, "290,200", "--ms", "120");
  await soon("down-button");
  await soon("up-root");
  const dragged = (await inspect("status")).cursor;
  assert.deepEqual([dragged.source, dragged.pressed, dragged.x, dragged.y], ["virtual", false, 290, 200]);
  assert.ok((await inspect("tree")).cursor);
});

test("plain dev reports live diagnostics and restarts for new ABI and shard", { timeout: 300000 }, async t => {
  const dir = mkdtempSync(join(TEMP, "lith-restart-"));
  const file = join(dir, "main.ts");
  const project = join(dir, "tsconfig.json");
  // The program bears the name of the package that owns the native module below, so that it may import it: through that
  // package's own code the edit would add subclasses, which restarts for inheritance before any shard is looked at.
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@lapisui/camera", type: "module" }));
  writeFileSync(project, JSON.stringify({ extends: resolve("examples/tsconfig.base.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"] }));
  const loop = 'setInterval(() => console.log("active"), 200);\n';
  writeFileSync(file, loop);
  const child = spawn(nativeLith(), ["dev", "--project", project, "--jobs", "2", "--json"],
    { stdio: ["ignore", "pipe", "inherit"] });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
    rmSync(dir, { recursive: true, force: true });
  });
  const messages = [];
  let pending = "";
  child.stdout.setEncoding("utf8").on("data", text => {
    const lines = (pending + text).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      const packet = JSON.parse(line);
      assert.equal(packet.command, "dev");
      assert.ok(packet.result, JSON.stringify(packet.error));
      messages.push(packet.result);
    }
  });
  const wait = async predicate => until(t.signal, () => {
    assert.equal(child.exitCode, null, JSON.stringify(messages.slice(-5)));
    return messages.find(predicate);
  });
  await wait(m => m.state === "ready");
  const h = createNodeCliHost();
  h.cwd = () => dir;
  h.openChecker = () => { throw Error("unexpected cold compile"); };
  let output = "";
  h.stdout = text => { output += text; };
  const check = async status => {
    output = "";
    assert.equal(await runCli(h, ["check", "--project", project, "--json"]), status, output);
    const { result } = JSON.parse(output);
    assert.equal(result.resident, true);
    return result;
  };
  await check(0);
  writeFileSync(file, 'const bad: number = "a";\n' + loop);
  await wait(m => m.state === "error");
  assert.ok((await check(1)).diagnostics.some(d => d.code === "TS2322" && d.span.line === 1));
  const libc = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
  const ffi = 'import { dlopen } from "lith:ffi";\n' +
    'const lib = dlopen("' + libc + '", { abs: { arguments: ["int32"], return: "int32" } } as const);\n' +
    'console.log(lib.functions.abs(-7));\n';
  writeFileSync(file, ffi + loop);
  const abi = await wait(m => m.state === "restart" || (m.state === "error" && m.code !== "compile"));
  assert.equal(abi.state, "restart", abi.diagnostic);
  assert.equal(abi.code, "ffi");
  await check(0);
  // a module of runtime-lapis, the archive that a program of the standard library alone does not link
  writeFileSync(file, 'import { installScanner } from "lith:native:barcode";\n' +
    'console.log(typeof installScanner);\n' + ffi + loop);
  const shards = await wait(m => m.revision > abi.revision && (m.state === "restart" || m.state === "error"));
  assert.equal(shards.state, "restart", shards.diagnostic);
  assert.equal(shards.code, "shards");
  await check(0);
  const endpoint = join(dir, ".lith/dev.json");
  const before = JSON.parse(readFileSync(endpoint, "utf8"));
  output = "";
  assert.equal(await runCli(h, ["inspect", "break", "--exception", "uncaught", "--json"]), 0, output);
  const after = JSON.parse(readFileSync(endpoint, "utf8"));
  assert.ok(after.inspect && after.port === before.port && after.controlToken === before.controlToken);
  await check(0);
});

// Scenario 4. A real `lith dev --inspect-brk` Lapis child on the
// headless vsync presenter (T0 advances by itself). Run after
// `lith-native.mjs lapis-archive`.
// DOM: document, expanded-subtree increments and column-exact `.tsx` creation
// sites (lapis-compiler under --inspect), `$0` and its [[FunctionLocation]].
// Scenario 4: with T1 paused at a breakpoint, T0 keeps presenting: the bounce
// animation advances frame by frame and an injected wheel tick scrolls a
// <Scroll> on T0 (measured through DOM.getBoxModel, which reads T0's rows),
// while DOM / CSS / Overlay commands keep answering; an injected pointer picks
// the moved node on T0, which leaves inspect mode, and the client's
// pushNodesByBackendIdsToFrontend receives DOM.setChildNodes as Chrome expects;
// a CSS edit made while paused takes effect once T1 resumes. A literal class is a
// matched rule in its own sheet that starts at the literal in the .tsx; editing
// the rule edits every element made from that literal.
const overlaySource = `import { View, Show, Scroll } from "@lapisui/core";
import { motionValue } from "@lapisui/core/motion";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest } from "@lapisui/core/native-test";

const offset = motionValue(0);
offset.subscribe(y => console.error("[probe] offset=" + y + ";"));
const more = signal(false);
function App() {
  return <View class="w-full h-full bg-white p-4">
    <View class="size-12 bg-blue-500 animate-bounce"/>
    <Show when={more.value}><View class="size-4 bg-red-500"/></Show>
    <Scroll scrollY={offset} class="h-8 w-16 bg-gray-100"><View class="h-40 w-16 bg-green-500"/><Dot/><Dot/></Scroll>
  </View>;
}
const app = renderNativeTest(App, { width: 160, height: 120, mode: "vsync" });
let ticks = 0;
async function loop() {
  for (;;) {
    await app.frameAsync();
    ticks++;
    if (ticks === 10) {
      console.error("[probe] ready");
      setTimeout(() => { more.value = true; }, 4000);
    }
  }
}
void loop();
setInterval(() => { ticks += 0; }, 20);
function Dot() { return <View class="size-2 bg-gray-500"/>; }
`;
const BOUNCE_LINE = overlaySource.split("\n").findIndex(l => l.includes("animate-bounce"));
const DOT_LINE = overlaySource.split("\n").findIndex(l => l.startsWith("function Dot"));
const DOT_CLASS = overlaySource.split("\n")[DOT_LINE].indexOf('"size-2');

// DevTools connects before the program runs, asks for the document once, and again when it hears of a new one.
test("a document is empty until DOM.documentUpdated, and there from then on", { timeout: 300000 }, async t => {
  const { page: target } = await launchPage(t, overlaySource, { LITH_UI_RENDERER: "reference" });
  const c = await connect(target.webSocketDebuggerUrl, t.signal);
  t.after(() => c.close());
  await c.call("DOM.enable");
  assert.equal((await c.call("DOM.getDocument")).root.childNodeCount, 0);
  await c.call("Runtime.runIfWaitingForDebugger");
  await c.event("DOM.documentUpdated");
  const { root } = await c.call("DOM.getDocument", { depth: -1 });
  assert.equal(root.childNodeCount, 1);
});

test("the first look at the tree may come while T1 is paused, long after the last scene", { timeout: 300000 }, async t => {
  const { c } = await startPage(t, overlaySource, { LITH_UI_RENDERER: "reference" });
  await c.call("Debugger.enable");
  await c.call("Debugger.pause");
  await c.event("Debugger.paused");
  try {
    const { root } = await c.call("DOM.getDocument", { depth: -1 });
    const all = n => [n, ...(n.children ?? []).flatMap(all)];
    const bounce = all(root).find(n => n.sourceLocation?.lineNumber === BOUNCE_LINE);
    assert.ok(bounce, JSON.stringify(root));
    const { model } = await c.call("DOM.getBoxModel", { backendNodeId: bounce.backendNodeId });
    assert.deepEqual([model.width, model.height], [48, 48]);
  } finally { await c.call("Debugger.resume"); }
});

const pictureSource = `import { View, Image } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const app = renderNativeTest(() => <View class="w-full h-full"><Image src={pixel} class="size-8"/><Image src={pixel} class="size-4"/></View>, { width: 64, height: 64 });
async function load() {
  for (let i = 0; i < 12; i++) await app.frameAsync();
  console.error("[probe] ready");
}
void load();
setInterval(() => {}, 100);
`;

// tools/inspector/inspect-images.mjs has the same for a real device
test("a heap snapshot has the pictures of a page at rest, also while T1 is paused", { timeout: 300000 }, async t => {
  const { c } = await startPage(t, pictureSource, { LITH_UI_RENDERER: "reference" });
  /** The rows of the UI, by kind: name and bytes. */
  const pictures = async () => {
    let text = "";
    await c.call("HeapProfiler.takeHeapSnapshot");
    do text += (await c.event("HeapProfiler.addHeapSnapshotChunk")).chunk; while (!text.trimEnd().endsWith("]}"));
    const { snapshot, nodes, strings } = JSON.parse(text), fields = snapshot.meta.node_fields, rows = [];
    for (let i = 0; i < nodes.length; i += fields.length) {
      const [, kind, scene] = /^Lapis \/ (\w+) #.* scene (\d+)/.exec(strings[nodes[i + fields.indexOf("name")]]) ?? [];
      if (kind) rows.push([kind, nodes[i + fields.indexOf("self_size")], scene]);
    }
    return rows;
  };
  const atRest = await pictures();
  assert.deepEqual(atRest.filter(([kind]) => kind === "CpuImage").map(([, bytes]) => bytes), [4], "two views, one picture");
  assert.equal(atRest.filter(([kind]) => kind === "Lease").length, 1);
  assert.equal(atRest.filter(([kind]) => kind === "GpuTexture").length, 1, "the renderer in software has a copy too, as a device has");
  assert.ok(atRest.some(([kind, bytes]) => kind === "GlyphAtlas" && bytes > 0), "that is from T0");
  assert.equal(new Set(atRest.map(([, , scene]) => scene)).size, 1);
  await c.call("Debugger.pause");
  await c.event("Debugger.paused");
  assert.deepEqual(await pictures(), atRest);
  await c.call("Debugger.resume");
});

test("Lapis DOM, Overlay and T0 picking while T1 is paused", { timeout: 300000 }, async t => {
  const { c, output } = await startPage(t, overlaySource, { LITH_UI_RENDERER: "reference" });
  const { root: document } = await c.call("DOM.getDocument", { depth: -1 });
  assert.equal(document.nodeType, 9);
  // Creation sites are the JSX elements' own 0-based line and UTF-16 column.
  const parents = new Map();
  const walk = n => (n.children ?? []).flatMap(c => { parents.set(c, n); return [c, ...walk(c)]; });
  const at = n => n.sourceLocation && [n.sourceLocation.lineNumber, n.sourceLocation.columnNumber];
  const bounce = walk(document).find(n => n.localName === "view" && n.childNodeCount === 0 && at(n)?.[0] === BOUNCE_LINE);
  assert.ok(bounce, JSON.stringify(document));
  const view = parents.get(bounce);
  assert.deepEqual(at(bounce), [BOUNCE_LINE, 4], JSON.stringify(bounce));
  assert.deepEqual(at(view), [BOUNCE_LINE - 1, 9], JSON.stringify(view));
  assert.match(bounce.sourceLocation.url, /^file:\/\/.*\/main\.tsx$/);
  assert.equal(bounce.attributes[0], "lith-source");
  assert.equal(bounce.attributes[1], bounce.sourceLocation.url + `:${BOUNCE_LINE + 1}:5`);
  // Class rules come from the source that was compiled, whatever the file says by now.
  writeFileSync(fileURLToPath(bounce.sourceLocation.url), "// edited since\n" + overlaySource);
  const described = await c.call("DOM.describeNode", { backendNodeId: bounce.backendNodeId });
  assert.equal(described.node.nodeId, bounce.nodeId);
  const stack = await c.call("DOM.getNodeStackTraces", { nodeId: bounce.nodeId });
  assert.deepEqual([stack.creation.callFrames[0].lineNumber, stack.creation.callFrames[0].columnNumber], [BOUNCE_LINE, 4]);

  // $0 and Reveal in Sources: the selected node's [[FunctionLocation]] is its creation site.
  await c.call("DOM.setInspectedNode", { nodeId: bounce.nodeId });
  const $0 = (await c.call("Runtime.evaluate", { expression: "$0", includeCommandLineAPI: true })).result;
  assert.equal($0.subtype, "node", JSON.stringify($0));
  const properties = await c.call("Runtime.getProperties", { objectId: $0.objectId, ownProperties: true });
  const location = properties.internalProperties.find(p => p.name === "[[FunctionLocation]]").value.value;
  assert.deepEqual(location, { scriptId: bounce.sourceLocation.scriptId, lineNumber: BOUNCE_LINE, columnNumber: 4 });
  assert.equal((await c.call("DOM.requestNode", { objectId: $0.objectId })).nodeId, bounce.nodeId);

  // The expanded root view receives the Show child as an increment.
  const inserted = await c.event("DOM.childNodeInserted");
  assert.equal(inserted.parentNodeId, view.nodeId);
  assert.equal(inserted.node.localName, "view");
  assert.deepEqual(at(inserted.node), [BOUNCE_LINE + 1, 28], JSON.stringify(inserted.node));
  const late = await c.call("CSS.getMatchedStylesForNode", { backendNodeId: inserted.node.backendNodeId });
  assert.equal(late.matchedCSSRules[0]?.rule.selectorList.text, ".size-4.bg-red-500", JSON.stringify(late));
  assert.equal((await c.event("CSS.styleSheetAdded")).header.styleSheetId, late.matchedCSSRules[0].rule.styleSheetId);

  // Scenario 4.
  const scroller = walk(document).find(n => at(n)?.[0] === BOUNCE_LINE + 2 && n.childNodeCount > 0);
  const content = scroller && walk(scroller).find(n => at(n)?.[0] === BOUNCE_LINE + 2 && n.childNodeCount === 0);
  assert.ok(content, "the <Scroll> and its content are in the document " + JSON.stringify(document));
  const quad = async backendNodeId => (await c.call("DOM.getBoxModel", { backendNodeId })).model.border;
  const centre = q => ({ x: (q[0] + q[2]) / 2, y: (q[1] + q[5]) / 2 });
  const dots = walk(document).filter(n => at(n)?.[0] === DOT_LINE);
  assert.equal(dots.length, 2, "two elements from one class literal");
  await c.call("Debugger.pause");
  await c.event("Debugger.paused");
  try {
    const box = () => quad(bounce.backendNodeId);
    const first = await box();
    const moved = await until(t.signal, async () => { const q = await box(); return q[1] !== first[1] && q; });
    assert.equal(moved[0], first[0]);

    // T0 keeps presenting while T1 is paused: the animation advances every frame, an injected wheel
    // tick scrolls on T0, and DOM / CSS / Overlay commands keep answering.
    const latencies = [];
    const timed = async (method, params) => { const t0 = performance.now(); const r = await c.call(method, params); latencies.push(performance.now() - t0); return r; };
    const ys = new Set();
    // A look every 25 ms or so. The machine may delay the looks; what each of them finds is T0's doing.
    const LOOKS = 30;
    for (let i = 0; i < LOOKS; i++) {
      ys.add((await timed("DOM.getBoxModel", { backendNodeId: bounce.backendNodeId })).model.border[1]);
      await timed("CSS.getComputedStyleForNode", { nodeId: bounce.nodeId });
      await new Promise(r => setTimeout(r, 15));
    }
    const top = (await quad(content.backendNodeId))[1];
    await timed("Input.dispatchMouseEvent", { type: "mouseWheel", deltaX: 0, deltaY: 40, ...centre(await quad(scroller.backendNodeId)) });
    await until(t.signal, async () => (await timed("DOM.getBoxModel", { backendNodeId: content.backendNodeId })).model.border[1] === top - 40);
    latencies.sort((a, b) => a - b);
    console.error(`[scenario 4] paused: ${ys.size} distinct animation frames in ${LOOKS} looks, scrolled ${top} -> ${top - 40}, ` +
      `${latencies.length} commands p50 ${latencies[latencies.length >> 1].toFixed(1)} ms max ${latencies.at(-1).toFixed(1)} ms`);
    assert.ok(ys.size >= 10, `${LOOKS} looks found T0 at ${ys.size} distinct animation frames while T1 was paused`);
    assert.ok(latencies.at(-1) < 1000, `DevTools commands answered while paused (max ${latencies.at(-1)} ms)`);

    // Picking: a fresh document (only the root expanded), as after a reload of the Elements panel.
    const { root: fresh } = await c.call("DOM.getDocument", { depth: 1 });
    assert.equal(fresh.nodeType, 9);
    const highlightConfig = { contentColor: { r: 0, g: 128, b: 255, a: 0.5 }, borderColor: { r: 255, g: 0, b: 0, a: 1 } };
    await c.call("Overlay.highlightNode", { backendNodeId: bounce.backendNodeId, highlightConfig });
    const now = await box();
    assert.equal((await c.call("DOM.getNodeForLocation", centre(now))).backendNodeId, bounce.backendNodeId);
    await c.call("Overlay.setInspectMode", { mode: "searchForNode", highlightConfig });
    await c.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...centre(await box()) });
    assert.equal((await c.event("Overlay.inspectNodeRequested")).backendNodeId, bounce.backendNodeId);
    // The pick left inspect mode on T0: the next press is not a pick but an ordinary pointer sample, and it never reports a pick.
    await c.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...centre(await box()) });
    await c.call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...centre(await box()) });
    // Chrome's OverlayModel resolves the picked backend id; the path arrives as DOM.setChildNodes first.
    const pushed = await c.call("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [bounce.backendNodeId] });
    const set = await c.event("DOM.setChildNodes");
    assert.equal(set.parentId, fresh.children[0].nodeId);
    const picked = pushed.nodeIds[0];
    assert.ok(picked > 0);
    assert.equal((await c.call("DOM.describeNode", { nodeId: picked })).node.backendNodeId, bounce.backendNodeId);
    await c.call("Overlay.setInspectMode", { mode: "none" });
    await c.call("Overlay.hideHighlight");

    // CSS: a Styles edit of the inline sheet is queued while T1 is paused.
    const matched = await c.call("CSS.getMatchedStylesForNode", { nodeId: picked });
    assert.equal(matched.inlineStyle.styleSheetId, "lith-inline-" + bounce.backendNodeId);
    assert.ok((await c.call("CSS.getComputedStyleForNode", { nodeId: picked })).computedStyle.length > 0);
    const edited = await c.call("CSS.setStyleTexts", { edits: [{ styleSheetId: matched.inlineStyle.styleSheetId,
      range: matched.inlineStyle.range, text: "width: 80px;" }] });
    assert.equal(edited.styles[0].cssText, "width: 80px;");
    const inline = await c.call("CSS.getInlineStylesForNode", { nodeId: picked });
    assert.deepEqual(inline.inlineStyle, edited.styles[0]);
    const paused = await box();
    assert.equal(paused[2] - paused[0], 48, "T1 has not laid the edit out yet");

    // Class literals: one rule per literal, its sheet announced first and starting at the literal in the .tsx.
    const rule = matched.matchedCSSRules[0]?.rule;
    assert.equal(rule?.selectorList.text, ".size-12.bg-blue-500.animate-bounce", JSON.stringify(matched));
    const added = await c.event("CSS.styleSheetAdded");
    assert.equal(added.header.styleSheetId, rule.styleSheetId);
    assert.deepEqual([added.header.sourceURL, added.header.startLine, added.header.startColumn], [bounce.sourceLocation.url, BOUNCE_LINE, 16]);
    assert.ok(rule.style.cssProperties.some(p => p.name === "background-color"), JSON.stringify(rule));
    assert.ok(rule.style.range, "the rule's style is editable");
    const ruleOf = async n => (await c.call("CSS.getMatchedStylesForNode", { backendNodeId: n.backendNodeId })).matchedCSSRules[0].rule;
    const [dot0, dot1] = [await ruleOf(dots[0]), await ruleOf(dots[1])];
    assert.equal(dot0.styleSheetId, dot1.styleSheetId);
    assert.ok(dot0.styleSheetId.endsWith(`-${DOT_LINE}-${DOT_CLASS}`), dot0.styleSheetId);
    const ruled = await c.call("CSS.setStyleTexts", { edits: [{ styleSheetId: dot0.styleSheetId, range: dot0.style.range, text: "width: 24px;" }] });
    assert.equal(ruled.styles[0].cssText, "width: 24px;");
    assert.equal((await ruleOf(dots[1])).style.cssText, "width: 24px;");
    for (const d of dots) { const q = await quad(d.backendNodeId); assert.equal(q[2] - q[0], 8, "T1 has not laid the rule edit out yet"); }
  } finally {
    await c.call("Debugger.resume");
  }
  const width = async () => { const q = await quad(bounce.backendNodeId); return q[2] - q[0]; };
  await until(t.signal, async () => await width() === 80);
  assert.equal((await c.call("CSS.getInlineStyles", { backendNodeId: bounce.backendNodeId })).inlineStyle.cssText, "width: 80px;");
  // The rule edit reached both elements made from the literal; their inline sheets stay empty.
  for (const d of dots) {
    await until(t.signal, async () => { const q = await quad(d.backendNodeId); return q[2] - q[0] === 24; });
    assert.equal((await c.call("CSS.getInlineStyles", { backendNodeId: d.backendNodeId })).inlineStyle.cssText, "");
  }
  // T1 accepted the wheel T0 applied while it was paused: the content stays scrolled.
  assert.equal((await quad(content.backendNodeId))[1], (await quad(scroller.backendNodeId))[1] - 40);
  // T0 reports every frame of the scroll, and T1 hears them all once it runs: an animation of 120 ms is 7 or 8 headless frames of 1/60 s.
  const frames = () => [...output().matchAll(/\[probe\] offset=([\d.]+);/g)].map(m => Number(m[1]));
  await until(t.signal, () => frames().at(-1) === 40);
  assert.ok(new Set(frames().filter(y => y > 0 && y < 40)).size >= 5, "the wheel scroll animated on T0 (" + frames() + ")");
});

// Every command in `protocol()` is sent once, in an order that gives it something to answer; the client checks each
// reply and event against the protocol (cdp-schema.json). A row: method, its parameters (from what earlier rows left
// in `s`), and what to keep or wait for. A command without a row fails the last test.
const answered = new Set(protocolCommands().filter(m => m.startsWith("Lith.")));
function protocolCommands() {
  return JSON.parse(protocol()).domains.flatMap(d => d.commands.map(c => d.domain + "." + c.name));
}
async function play(rows, s, call) {
  for (const [method, params, then] of rows) {
    const result = await call(method, typeof params === "function" ? params(s) : params ?? {});
    answered.add(method);
    await then?.(s, result);
  }
}

const tableSource = `import { Worker } from "lith:worker";
class Box { value = 7; }
const box = new Box();
const list: number[] = [];
for (let i = 0; i < 300; i++) list.push(i);
const bytes = new Uint8Array(100000);
function tick(n: number, list: number[]): number {
  let local = n + box.value;
  try { local += list.length + bytes.length; } catch { local++; }
  return local;
}
fetch("BASE/data").then(r => r.text()).then(text => console.log("got", text, box));
const worker = new Worker(new URL("./worker.ts", import.meta.url));
worker.on("message", m => console.log("worker", String(m)));
setInterval(() => { tick(1, list); }, 20);
`;
const nodeRows = [
  ["Browser.getVersion"],
  ["Page.enable"],
  ["Page.getResourceTree"],
  ["Runtime.enable"],
  ["Log.enable"],
  ["Network.enable"],
  ["Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
  ["Network.emulateNetworkConditionsByRule", { offline: false, matchedNetworkConditions: [{ urlPattern: "*/none", latency: 5, downloadThroughput: -1, uploadThroughput: -1 }] }],
  ["Network.overrideNetworkState", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
  ["Target.setDiscoverTargets", { discover: true }],
  ["Debugger.enable", {}, async s => { s.script = (await s.event("Debugger.scriptParsed", p => p.url.endsWith("sample.ts"))).scriptId; }],
  ["Debugger.setAsyncCallStackDepth", { maxDepth: 8 }],
  ["Runtime.runIfWaitingForDebugger", {}, async s => {
    s.request = (await s.event("Network.loadingFinished")).requestId;
    s.worker = (await s.event("Target.targetCreated", p => p.targetInfo.type === "worker")).targetInfo.targetId;
    s.box = (await s.event("Runtime.consoleAPICalled", p => p.args.length === 3)).args[2].objectId;
  }],
  ["Network.getResponseBody", s => ({ requestId: s.request })],
  ["Network.disable"],
  ["Target.getTargets"],
  ["Target.getTargetInfo", s => ({ targetId: s.worker })],
  ["Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s => s.event("Target.attachedToTarget")],
  ["Target.setAutoAttach", { autoAttach: false, flatten: true, waitForDebuggerOnStart: false }, s => s.event("Target.detachedFromTarget")],
  ["Target.attachToTarget", s => ({ targetId: s.worker, flatten: true }), (s, r) => { s.session = r.sessionId; }],
  ["Target.detachFromTarget", s => ({ sessionId: s.session })],
  ["NodeWorker.enable", { waitForDebuggerOnStart: false }, async s => { s.session = (await s.event("NodeWorker.attachedToWorker")).sessionId; }],
  ["NodeWorker.sendMessageToWorker", s => ({ sessionId: s.session, message: JSON.stringify({ id: 1, method: "Runtime.getHeapUsage", params: {} }) }), async s => {
    const { message } = await s.event("NodeWorker.receivedMessageFromWorker");
    checkResult("Runtime.getHeapUsage", JSON.parse(message).result);
  }],
  ["NodeWorker.detach", s => ({ sessionId: s.session }), s => s.event("NodeWorker.detachedFromWorker")],
  ["NodeWorker.disable"],
  ["Debugger.getScriptSource", s => ({ scriptId: s.script })],
  ["Debugger.getPossibleBreakpoints", s => ({ start: { scriptId: s.script, lineNumber: 6 }, end: { scriptId: s.script, lineNumber: 10 } }), (s, r) => assert.ok(r.locations.length > 1)],
  ["Debugger.setBreakpointByUrl", s => ({ urlRegex: ".*sample\\.ts$", lineNumber: 8 }), async (s, r) => { s.point = r.breakpointId; s.frame = await s.paused(); }],
  ["Runtime.getProperties", s => ({ objectId: s.frame.scopeChain[0].object.objectId }), (s, r) => assert.ok(r.result.some(p => p.name === "local"))],
  ["Debugger.evaluateOnCallFrame", s => ({ callFrameId: s.frame.callFrameId, expression: "n", throwOnSideEffect: true })],
  ["Debugger.setVariableValue", s => ({ callFrameId: s.frame.callFrameId, scopeNumber: 0, variableName: "local", newValue: { value: 1 } })],
  ["Runtime.evaluate", { expression: "local" }, (s, r) => assert.equal(r.result.value, 1)],
  ["Debugger.stepOver", {}, async s => { s.frame = await s.paused(); }],
  ["Debugger.stepInto", {}, async s => { s.frame = await s.paused(); }],
  ["Debugger.removeBreakpoint", s => ({ breakpointId: s.point })],
  ["Debugger.stepOut", {}, s => s.paused()],
  ["Debugger.setPauseOnExceptions", { state: "none" }],
  ["Debugger.resume", {}, s => s.event("Debugger.resumed")],
  ["Debugger.setBreakpoint", s => ({ location: { scriptId: s.script, lineNumber: 8 } }), async s => { await s.paused(); }],
  ["Debugger.setBreakpointsActive", { active: false }],
  ["Debugger.resume"],
  ["Debugger.pause", {}, s => s.paused()],
  ["Debugger.disable"],
  ["HeapProfiler.enable"],
  ["HeapProfiler.getHeapObjectId", s => ({ objectId: s.box }), (s, r) => { s.heapId = r.heapSnapshotObjectId; }],
  ["HeapProfiler.getObjectByHeapObjectId", s => ({ objectId: s.heapId }), (s, r) => { s.copy = r.result.objectId; }],
  ["HeapProfiler.addInspectedHeapObject", s => ({ heapObjectId: s.heapId })],
  ["Runtime.evaluate", { expression: "$0" }, (s, r) => assert.equal(r.result.className, "Box")],
  ["Runtime.getProperties", s => ({ objectId: s.copy, ownProperties: true }), (s, r) => assert.equal(r.result[0].value.value, 7)],
  ["Runtime.releaseObject", s => ({ objectId: s.copy })],
  ["Runtime.releaseObjectGroup", { objectGroup: "console" }],
  ["Runtime.discardConsoleEntries"],
  ["Runtime.getHeapUsage", {}, (s, r) => assert.ok(r.backingStorageSize >= 100000, JSON.stringify(r))],
  ["HeapProfiler.collectGarbage"],
  ["HeapProfiler.takeHeapSnapshot", { reportProgress: true }, s => s.event("HeapProfiler.addHeapSnapshotChunk")],
  ["HeapProfiler.startSampling", { samplingInterval: 128 }],
  ["HeapProfiler.getSamplingProfile"],
  ["HeapProfiler.stopSampling"],
  ["HeapProfiler.disable"],
  ["Profiler.enable"],
  ["Profiler.setSamplingInterval", { interval: 100 }],
  ["Profiler.start", {}, () => new Promise(resolve => { setTimeout(resolve, 200); })],
  ["Profiler.stop", {}, (s, r) => assert.ok(r.profile.nodes.length > 0)],
  ["Profiler.disable"],
  ["Log.clear"],
  ["Log.disable"],
  ["Runtime.disable"],
];
const node = s => ({ backendNodeId: s.node.backendNodeId });
const highlightConfig = { contentColor: { r: 1, g: 2, b: 3, a: 0.5 } };
const pageRows = [
  ["DOM.enable"],
  ["CSS.enable"],
  ["Overlay.enable"],
  ["DOM.getDocument", { depth: 1 }, (s, r) => { s.parent = r.root.children[0]; }],
  ["DOM.requestChildNodes", s => ({ nodeId: s.parent.nodeId, depth: -1 }), async s => {
    const all = n => [n, ...(n.children ?? []).flatMap(all)];
    s.node = (await s.event("DOM.setChildNodes")).nodes.flatMap(all).find(n => n.sourceLocation?.lineNumber === BOUNCE_LINE);
  }],
  ["DOM.describeNode", node],
  ["DOM.getBoxModel", node, (s, r) => { s.at = { x: Math.round(r.model.content[0]) + 2, y: Math.round(r.model.content[1]) + 2 }; }],
  ["DOM.getNodeForLocation", s => s.at],
  ["DOM.pushNodesByBackendIdsToFrontend", s => ({ backendNodeIds: [s.node.backendNodeId] })],
  ["DOM.setInspectedNode", s => ({ nodeId: s.node.nodeId })],
  ["DOM.resolveNode", node, (s, r) => { s.object = r.object.objectId; }],
  ["DOM.requestNode", s => ({ objectId: s.object }), (s, r) => assert.equal(r.nodeId, s.node.nodeId)],
  ["Runtime.getProperties", s => ({ objectId: s.object })],
  ["DOM.setNodeStackTracesEnabled", { enable: true }],
  ["DOM.getNodeStackTraces", s => ({ nodeId: s.node.nodeId }), (s, r) => assert.equal(r.creation.callFrames.length, 1)],
  ["CSS.getMatchedStylesForNode", node, async s => { s.sheet = (await s.event("CSS.styleSheetAdded")).header.styleSheetId; }],
  ["CSS.getInlineStylesForNode", node, (s, r) => { s.inline = r.inlineStyle; }],
  ["CSS.getInlineStyles", node],
  ["CSS.getComputedStyleForNode", node, (s, r) => assert.ok(r.computedStyle.length > 0)],
  ["CSS.getComputedStyleForNode", s => ({ backendNodeId: s.parent.backendNodeId })],
  ["CSS.getStyleSheetText", s => ({ styleSheetId: s.sheet })],
  ["CSS.setStyleTexts", s => ({ edits: [{ styleSheetId: s.inline.styleSheetId, range: s.inline.range, text: "width: 40px;" }] })],
  ["Overlay.highlightNode", s => ({ highlightConfig, ...node(s) })],
  ["Overlay.hideHighlight"],
  ["Overlay.setInspectMode", { mode: "searchForNode", highlightConfig }],
  ["Input.dispatchMouseEvent", s => ({ type: "mousePressed", button: "left", clickCount: 1, ...s.at }), s => s.event("Overlay.inspectNodeRequested")],
  ["Overlay.setInspectMode", { mode: "none", highlightConfig }],
  ["Page.captureScreenshot", { format: "png" }],
  ["CSS.disable"],
  ["Overlay.disable"],
  ["DOM.disable"],
];

test("commands of a program answer with every field the protocol asks for", { timeout: 180000 }, async t => {
  const server = createServer((_, res) => res.end("data"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const { dir, entry } = sample(t, "inspect-table", tableSource.replace("BASE", "http://127.0.0.1:" + server.address().port));
  writeFileSync(join(dir, "worker.ts"), 'import { parentPort } from "lith:worker";\nparentPort!.on("message", () => {});\nsetInterval(() => {}, 1000);\n');
  const { call, packets, until: wait } = await attachTarget(t, entry);
  const event = (method, match = () => true) => wait(() => {
    const at = packets.findIndex(p => p.method === method && match(p.params));
    return at >= 0 && packets.splice(at, 1)[0].params;
  });
  await play(nodeRows, { event, paused: async () => (await event("Debugger.paused")).callFrames[0] }, call);
  // An array past 100 elements is read in ranges, with DevTools' own helper functions.
  await play([
    ["Runtime.enable"], ["Debugger.enable"],
    ["Debugger.setBreakpointsActive", { active: true }],
    ["Debugger.setBreakpointByUrl", { url: pathToFileURL(entry).href, lineNumber: 7 }, async s => { s.frame = (await event("Debugger.paused")).callFrames[0]; }],
    ["Debugger.evaluateOnCallFrame", s => ({ callFrameId: s.frame.callFrameId, expression: "list" }), (s, r) => { s.list = r.result.objectId; }],
    ["Runtime.callFunctionOn", s => ({ objectId: s.list, functionDeclaration: "function packRanges(fromIndex, toIndex, bucketThreshold) {}", arguments: [{ value: 0 }, { value: 299 }, { value: 100 }], returnByValue: true })],
    ["Runtime.callFunctionOn", s => ({ objectId: s.list, functionDeclaration: "function buildArrayFragment(fromIndex, toIndex) {}", arguments: [{ value: 0 }, { value: 99 }] })],
    ["Debugger.resume"],
  ], {}, call);
});

test("commands of a page answer with every field the protocol asks for", { timeout: 300000 }, async t => {
  const { c } = await startPage(t, overlaySource, { LITH_UI_RENDERER: "reference" });
  await play(pageRows, { event: method => c.event(method) }, c.call);
});

test("no command of the protocol is left out of the two tables", () => {
  assert.deepEqual(protocolCommands().filter(m => !answered.has(m)), []);
});
