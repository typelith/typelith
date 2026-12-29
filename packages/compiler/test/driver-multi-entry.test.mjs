import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativeRequirements } from "../src/driver/project/app-modules.ts";
import { scanArchiveManifest } from "../src/driver/toolchain/archive.ts";
import { manifestSection } from "../src/driver/toolchain/toolchain.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { ar, elf, enc } from "./support/archive-builder.mjs";
import { factoryArchive } from "./support/factory-archive.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";
import { runLith } from "./support/lith.mjs";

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

test("bundle uses reachable generated modules and rejects transitive foreground dependencies", async t => {
  const { build, path, write } = fixture(t);
  write("unused.gen.ts", 'export class Marker {}');
  write("main.ts", 'import type { Marker } from "./unused.gen.js"; const value: Marker | null = null; import { camera } from "./camera.gen.js"; camera();');
  write("camera.gen.ts", 'export function camera() { console.log("camera"); }');
  write("lith-native.json", { version: 1, modules: {
    "camera.gen.ts": { platform: "ios", module: "Capture", kind: "ui", requires: { frameworks: ["UIKit"], infoPlist: ["NSCameraUsageDescription"] } },
    "unused.gen.ts": { platform: "ios", requires: { infoPlist: ["NSMicrophoneUsageDescription"] } },
  } });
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
  // The row's kind decides, not the frameworks it links or the package's name: a headless entry may reach a module
  // that links UIKit without declaring a foreground kind, and a foreground row is refused whatever it links.
  write("lith-native.json", { version: 1, modules: {
    "camera.gen.ts": { platform: "ios", module: "Capture", requires: { frameworks: ["UIKit"], infoPlist: ["NSCameraUsageDescription"] } },
  } });
  write("package.json", { name: "lapis", type: "module" });
  await build(args);
  write("lith-native.json", { version: 1, modules: { "camera.gen.ts": { platform: "ios", module: "Capture", kind: "foreground", requires: {} } } });
  assert.match(await build(args, 1), /headless entry reaches lapis:camera\.gen\.ts \(foreground\)/);
  write("lith-native.json", { version: 1, modules: { "camera.gen.ts": { platform: "ios", kind: "window", requires: {} } } });
  assert.match(await build(args, 1), /invalid native kind window/);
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
  const internet = ["android.permission.INTERNET"];
  assert.deepEqual(await permissions('console.log(JSON.stringify([1]), new URL("https://a.example/").host);'), []);
  assert.deepEqual(await permissions('import { connectUnix } from "lith:net"; await connectUnix("/x"); console.log(await new Response("x").text());'), []);
  assert.deepEqual(await permissions('const r = await fetch("https://a.example/"); console.log(r.status);'), internet);
  assert.deepEqual(await permissions('const s = new WebSocket("wss://a.example/"); s.onopen = () => s.close();'), internet);
  assert.deepEqual(await permissions('import { connectTcp } from "lith:net"; await connectTcp({ host: "a.example", port: 1 });'), internet);
});

test("an Android application holds INTERNET exactly when it reaches the QUIC half of @typelith/http23", async t => {
  const { build, path, write } = fixture(t);
  mkdirSync(path("node_modules/@typelith"), { recursive: true });
  symlinkSync(join(import.meta.dirname, "../../http23"), path("node_modules/@typelith/http23"), "dir");
  // The front end needs the declarations of lith:native:http23 only: the rows of the archive built for this machine
  const rows = scanArchiveManifest(readFileSync(factoryArchive()), "liblith.a").rows
    .filter(row => !["feature", "inline", "link"].includes(row.k))
    .map(row => row.k === "runtime" ? { ...row, triple: "x86_64-linux-android" } : row);
  writeFileSync(path("android.a"), ar([{ name: "manifest.o", data: elf([{ name: manifestSection("elf"), data: enc(rows.map(row => JSON.stringify(row)).join("\n")) }]) }]));
  const permissions = async source => {
    write("main.ts", source);
    await build(["--project", path("tsconfig.json"), "--bundle-app", "--target", "x86_64-linux-android", "--lib", path("android.a"), "--emit", "hir", "-o", path("out")]);
    return readFileSync(path("out/AndroidManifest.xml"), "utf8").match(/(?<=<uses-permission android:name=")[^"]+/g) ?? [];
  };
  const internet = ["android.permission.INTERNET"];
  assert.deepEqual(await permissions('import { connect, local } from "@typelith/http23"; const c = await connect(local("/x")); console.log((await c.fetch("/")).status);'), []);
  assert.deepEqual(await permissions('import { generateIdentity, listenLocal, serve } from "@typelith/http23"; console.log(generateIdentity().fingerprint); serve(await listenLocal("/x"), () => new Response("x"));'), []);
  assert.deepEqual(await permissions('import type { QuicTarget } from "@typelith/http23"; const target: QuicTarget | null = null; console.log(target);'), []);
  assert.deepEqual(await permissions('import { connect, quic } from "@typelith/http23"; const c = await connect(quic({ host: "a.example", port: 1, fingerprint: "x" })); console.log((await c.fetch("/")).status);'), internet);
  assert.deepEqual(await permissions('import { generateIdentity, listenQuic, serve } from "@typelith/http23"; serve(await listenQuic({ identity: generateIdentity(), clients: "any" }), () => new Response("x"));'), internet);
});

test("PostgreSQL and MySQL need INTERNET on Android, SQLite does not", () => {
  const packageDir = join(import.meta.dirname, "../../db");
  const needs = (file, os) => {
    const key = "@typelith/db:" + file;
    readFileSync(join(packageDir, file));
    return nativeRequirements(createNodeCliHost(process.env), new Map([[key, { file: join(packageDir, file), packageDir }]]), new Set([key]), os, new Set()).get("permissions") ?? [];
  };
  assert.deepEqual(needs("src/postgres.ts", "android"), ["android.permission.INTERNET"]);
  assert.deepEqual(needs("src/mysql.ts", "android"), ["android.permission.INTERNET"]);
  assert.deepEqual(needs("src/sqlite/native.ts", "android"), []);
  needs("src/postgres.ts", "linux");
});

test("the runner of background tasks that the Android firmware names is an entry of its package", () => {
  const read = path => JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"));
  const { backgroundRunner } = read("crates/lapis-host/android/firmware.json"), { name, exports } = read("packages/background/package.json");
  assert.ok(backgroundRunner.startsWith(name + "/"), backgroundRunner);
  assert.ok(exports["." + backgroundRunner.slice(name.length)]?.["lith-android"], backgroundRunner);
});
