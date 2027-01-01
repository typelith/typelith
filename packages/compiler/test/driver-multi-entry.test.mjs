import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileSource, LITH_TSCONFIG } from "./support/front-end.mjs";
import { runLith } from "./support/lith.mjs";
import { nativeAppModules } from "../../lapis-capability-types/test/support/native-modules.mjs";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { nativeRequirements } from "../src/driver/project/app-modules.ts";

const app = { id: "dev.example.test", name: "Test & App", schemes: ["example"], permissions: { camera: "scan & read" },
  backgroundTasks: [{ id: "dev.example.sync", entry: "rss-sync", androidJobId: 1001, kind: "refresh" }] };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "named-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = file => join(dir, file);
  const write = (file, data) => writeFileSync(path(file), typeof data === "string" ? data : JSON.stringify(data));
  write("main.ts", 'console.log("primary");');
  write("task.ts", 'console.log("task");');
  write("package.json", { name: "example", type: "module" });
  write("tsconfig.json", { extends: LITH_TSCONFIG, compilerOptions: { module: "NodeNext" }, files: ["main.ts"], lithCompilerOptions: {
    entrypoints: { "rss-sync": "./task.ts", main: "./main.ts" },
  } });
  write("lapis.app.json", app);
  let err = "";
  async function build(args, rc = 0) {
    const { code, stderr } = await runLith(["build", "--jobs", "1", "--cache-dir", path("cache"), ...args]);
    err = stderr;
    assert.equal(code, rc, err);
    return err;
  }
  return { build, path, write };
}

test("named entry thunks survive linking and only main is run at startup", async t => {
  const { build, path, write } = fixture(t);
  const project = ["--project", path("tsconfig.json")];
  await build([...project, "--emit", "ll", "-o", path("ir")]);
  const ir = readdirSync(path("ir")).filter(f => f.endsWith(".ll")).map(f => readFileSync(path("ir/" + f), "utf8")).join("\n");
  assert.match(ir, /@LithEntryTable = constant \[3 x/);
  assert.match(ir, /@entry.name.1 = private constant .*rss-sync/);
  assert.match(ir, /@entry.init.1\(ptr %iso\)[^}]*@lithprog_init\(ptr %iso, i32 1\)/);
  await build([...project, "-o", path("binary")]);
  assert.equal(execFileSync(path("binary"), { encoding: "utf8" }), "primary\n");
  write("tsconfig.json", { extends: LITH_TSCONFIG, compilerOptions: { module: "NodeNext" }, files: ["task.ts"] });
  const args = ["--entry", "main=" + path("task.ts"), "--entry", "alternate=" + path("main.ts")];
  await build([...args, "--release", "-o", path("reverse")]);
  assert.equal(execFileSync(path("reverse"), { encoding: "utf8" }), "task\n");
  await build([...args, "--entry", "library", "-o", path("library")]);
  const nm = execFileSync("nm", process.platform === "darwin" ? ["-gU", path("library")] : ["-D", path("library")], { encoding: "utf8" });
  assert.match(nm, /\b_?LithEntryTable\b/);
  assert.doesNotMatch(nm, /lith_native_lapis|wgpu_/);
});

const native = (platform, requires, kind) => `const needs: { platform: string; "lith:requirements": Record<string, string[]>; kind?: string } =
  ${JSON.stringify({ platform, "lith:requirements": requires, kind })};\n`;

test("bundle uses reachable generated modules and rejects transitive foreground dependencies", async t => {
  const { build, path, write } = fixture(t);
  write("unused.gen.ts", native("ios", { infoPlist: ["NSMicrophoneUsageDescription"] }) + "export class Marker {}");
  write("main.ts", 'import type { Marker } from "./unused.gen.js"; const value: Marker | null = null; import { camera } from "./camera.gen.js"; camera();');
  const camera = (kind, requires = {}) => write("camera.gen.ts", native("ios", requires, kind) + 'export function camera() { console.log("camera"); }');
  const ui = { frameworks: ["UIKit"], infoPlist: ["NSCameraUsageDescription"] };
  camera("ui", ui);
  const args = ["--project", path("tsconfig.json"), "--bundle-app", "--target", "aarch64-apple-ios-sim", "--emit", "hir", "-o", path("out")];
  await build(args);
  const plist = readFileSync(path("out/Info.plist"), "utf8");
  assert.match(plist, /scan &amp; read/);
  assert.match(plist, /BGTaskSchedulerPermittedIdentifiers.*dev.example.sync/);
  assert.doesNotMatch(plist, /Microphone/);
  assert.match(readFileSync(path("out/BackgroundTasks.c"), "utf8"), /rss-sync/);
  assert.deepEqual(JSON.parse(readFileSync(path("out/native-requirements.json"))).frameworks, ["UIKit"]);
  write("helper.ts", 'export { camera } from "./camera.gen.js";');
  write("task.ts", 'import { camera } from "./helper.js"; camera();');
  assert.match(await build(args, 1), /headless entry reaches example:camera\.gen\.ts \(ui\)/);
  // A headless task can link UIKit when the module has no foreground kind.
  camera(undefined, ui);
  write("package.json", { name: "lapis", type: "module" });
  await build(args);
  camera("foreground");
  assert.match(await build(args, 1), /headless entry reaches lapis:camera\.gen\.ts \(foreground\)/);
  camera("window");
  assert.match(await build(args, 1), /invalid native kind window/);
  camera(undefined);
  write("lapis.app.json", { ...app, backgroundTasks: [{ ...app.backgroundTasks[0], entry: "missing" }] });
  assert.match(await build(args, 1), /unknown background entry/);
});

test("an Android application holds INTERNET exactly when the program reaches a network call of std", async t => {
  const { build, path, write } = fixture(t);
  const permissions = async source => {
    write("main.ts", source);
    await build(["--project", path("tsconfig.json"), "--bundle-app", "--target", "x86_64-linux-android", "--emit", "hir", "-o", path("out")]);
    return readFileSync(path("out/AndroidManifest.xml"), "utf8").match(/(?<=<uses-permission android:name=")[^"]+/g) ?? [];
  };
  for (const name of ["CAMERA", "NFC", "NFC"]) {
    const permission = "android.permission." + name;
    write("package.json", { name: "example", type: "module", lith: { android: { ".": { permissions: [permission] } } } });
    assert.deepEqual(await permissions("console.log(1);"), [permission]);
  }
  write("package.json", { name: "example", type: "module" });
  const internet = ["android.permission.INTERNET"];
  assert.deepEqual(await permissions('console.log(JSON.stringify([1]), new URL("https://a.example/").host, await new Response("x").text());'), []);
  // one `connect` serves paths and host names, and which of them a program passes is not known when it is built
  assert.deepEqual(await permissions('import { connect } from "lith:sockets"; const s = connect({ path: "/x" }); await s.opened;'), internet);
  assert.deepEqual(await permissions('const r = await fetch("https://a.example/"); console.log(r.status);'), internet);
  assert.deepEqual(await permissions('const s = new WebSocket("wss://a.example/"); s.onopen = () => s.close();'), internet);
  assert.deepEqual(await permissions('import { connect } from "lith:sockets"; const s = connect({ hostname: "a.example", port: 1 }); await s.opened;'), internet);
});

test("SQLite does not need INTERNET on Android", async () => {
  const fe = await compileSource(new URL("../../db/src/sqlite/native.ts", import.meta.url), { stdClosure: true }, {}, undefined,
    ["esnext", "lith.web", "lith"], nativeAppModules());
  const needs = nativeRequirements(createNodeCliHost(process.env), fe.moduleFiles, new Set(fe.program.entryModules), "android", new Set());
  assert.deepEqual(needs.get("permissions") ?? [], []);
});

test("the runner of background tasks that the Android firmware names is an entry of its package", () => {
  const read = path => JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"));
  const { backgroundRunner } = read("crates/lapis-host/android/firmware.json"), { name, exports } = read("packages/background/package.json");
  assert.ok(backgroundRunner.startsWith(name + "/"), backgroundRunner);
  assert.ok(exports["." + backgroundRunner.slice(name.length)]?.["lith-android"], backgroundRunner);
});
