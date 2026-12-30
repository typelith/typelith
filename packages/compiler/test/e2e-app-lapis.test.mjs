// Exercise installed archives through the normal CLI (read-only: `prefix` assembles links, it builds nothing).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { shardIndex } from "../src/driver/toolchain/archive.ts";
import { readLiblithManifest, rustTriple, selectShards, manifestFromRows } from "../src/driver/project/prefix.ts";

const root = resolve(import.meta.dirname, "../../..");

test("default hello is GUI-free and shard selection exposes the Lapis manifest", () => {
  const node = process.execPath;
  const prefix = execFileSync(node, ["tools/lith-native.mjs", "prefix"], { cwd: root, encoding: "utf8" }).trim();
  const env = { ...process.env, LITH_HOME: prefix };
  const libDir = join(prefix, "lib", "lith", rustTriple(process.platform, process.arch));
  const standard = join(libDir, "liblith.a");
  const index = shardIndex(libDir, rustTriple(process.platform, process.arch),
    readFileSync(join(libDir, "manifest.json"), "utf8"), readFileSync(join(libDir, "abi-manifest.json"), "utf8"), "plain");
  const provider = key => join(libDir, index.slots.get(key).path);
  function selected(...needs) {
    const slots = selectShards(index, new Set(needs));
    for (const key of slots.keys()) assert.ok(existsSync(provider(key)), key);
    return manifestFromRows(index.rows.filter(r => slots.has(index.keys.get(r.shard))), libDir);
  }
  const lapis = provider("lapis-core");
  // The archive is built once by the gates (tools/lith-native.mjs lapis-archive, after liblith); a test never runs cargo.
  assert.ok(existsSync(lapis), `${lapis} is missing: run node tools/lith-native.mjs lapis-archive (the gates do it before the tests)`);
  const manifest = readLiblithManifest(readFileSync(standard), standard);
  assert.equal(manifest.hot, true, "default/liblith.a must enable hot");
  assert.ok(!manifest.appModules.some((mod) => mod.specifier === "lith:native:lapis"));
  assert.ok(!manifest.links.some(({ framework }) => framework === "AppKit" || framework === "Metal"));
  const lapisManifest = selected("lith:native:lapis", "lith:native:db_sqlite");
  assert.equal(lapisManifest.hot, true, "GUI selection must enable hot");

  const app = lapisManifest.appModules.find(m => m.specifier === "lith:native:lapis");
  const methods = new Set(app.bindings.filter(b => b.className === "LapisCompositor").map(b => b.name));
  for (const name of ["uiCommitBuffer", "flushChunk", "eventBuffer", "pollEventSegment"]) assert.ok(methods.has(name), name);
  for (const name of ["pollEvents", "setEventMask", "insertNode"]) assert.ok(!methods.has(name), name);

  const backend = provider("postgres");
  assert.ok(existsSync(backend), `${backend} is missing: run node tools/lith-native.mjs db-archive`);
  const backendManifest = selected("lith:native:db_sqlite", "lith:native:db_postgres", "lith:native:db_mysql");
  assert.ok(!backendManifest.appModules.some(m => m.specifier === "lith:native:lapis"));
  // TC-B1 split: the DB native specifier is one module per backend (lith:native:db_{sqlite,postgres,mysql}).
  // Every archive grants SQLite to @typelith/db; only the backend archive also carries the server pools.
  for (const archive of [manifest, lapisManifest, backendManifest]) {
    const sqlite = archive.appModules.find(m => m.specifier === "lith:native:db_sqlite");
    assert.equal(sqlite?.ownerPackage, "@typelith/db");
    assert.ok(sqlite.classes.some(c => c.name === "Database"));
    assert.ok(!archive.appModules.some(m => m.specifier === "lith:native:db"));
    for (const name of ["postgres", "mysql"]) {
      const server = archive.appModules.find(m => m.specifier === `lith:native:db_${name}`);
      assert.equal(server !== undefined, archive === backendManifest, `db_${name} only in the backend archive`);
      if (server) {
        assert.equal(server.ownerPackage, "@typelith/db");
        assert.ok(server.classes.some(c => c.name === "ServerPool"));
      }
    }
  }

  {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-lp0-"));
    const dir = tmp.path;
    const entry = join(dir, "main.ts");
    const output = join(dir, "program");
    const build = (...flags) => spawnSync(nativeLith(), ["build", entry, "-o", output, ...flags],
      { cwd: dir, env, encoding: "utf8" });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@lapisui/core", type: "module" }));
    writeFileSync(entry, 'console.log("hello");\n');
    const hello = build();
    assert.equal(hello.status, 0, hello.stderr);
    assert.equal(execFileSync(output, { encoding: "utf8" }), "hello\n");
    const dependencies = process.platform === "darwin"
      ? execFileSync("otool", ["-L", output], { encoding: "utf8" })
      : execFileSync("nm", [output], { encoding: "utf8", maxBuffer: 64 << 20 });
    assert.doesNotMatch(dependencies, /AppKit|Metal|lithapp_lapis/);
    const symbols = process.platform === "darwin" ? execFileSync("nm", [output], { encoding: "utf8", maxBuffer: 64 << 20 }) : dependencies;
    assert.doesNotMatch(symbols, /sqlite3_open|sqlite3_prepare|lithapp_db_/);
    console.log(process.platform === "darwin" ? dependencies.trim() : "nm program: no AppKit, Metal or lithapp_lapis symbols");

    writeFileSync(entry, 'import { LapisCompositor } from "lith:native:lapis";\nconsole.log(LapisCompositor.version() > 0);\n');
    const missing = build("--lib", join(dir, "missing.a"));
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /missing\.a/);
    const app = build();
    assert.equal(app.status, 0, app.stderr);
    assert.equal(execFileSync(output, { encoding: "utf8" }), "true\n");
  }
});

// The hot node-update and value-read loops reach Rust through "abi":"scalar" entries in release.
const scalarProgram = (segments) => `import { createLapisHost } from "lith:native:lapis";

import { Segments } from "${segments}";

const c = createLapisHost();
const mutations = new Segments(c, () => {});

// Hot node-update loop: batch tree edits and masks while keeping style updates scalar.
function build(root: number, count: number): number {
  let live = 0;
  for (let i = 0; i < count; i++) {
    const n = c.createElement(1);
    mutations.insert(root, n, 0);
    c.setStyle(n, i & 7);
    c.setStyleValue(n, 3, 0, i * 0.5);
    mutations.mask(n, 1);
    live += c.valid(n) ? 1 : 0;
  }
  console.log(c.firstChild(root) === 0);
  mutations.flushMutations();
  let attached = 0;
  for (let child = c.firstChild(root); child !== 0; child = c.nextSibling(child)) {
    if (c.parent(child) === root) attached++;
  }
  console.log(attached);
  return live;
}

// Animation-value read loop: valueSet / valueGet are scalar entries.
function animate(vid: number, steps: number): number {
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    c.valueSet(vid, i * 0.25, false);
    sum += c.valueGet(vid, 0);
  }
  return sum;
}

const root = c.createElement(1);
console.log(build(root, 1000), c.liveCount());
console.log(animate(c.valueCreate(1, 0), 1000), Number.isNaN(c.valueGet(12345, 0)));
`;

// UiCommitSeg rejects cycles before application. Keep both panic and Err coverage for scalar entries.
const FAILURES = `
try { mutations.insert(root, root, 0); mutations.flushMutations(); console.log("no throw"); } catch (e) { console.log("cycle", (e as Error).message); }
try { c.setStyleValue(root, -1, 0, 0); console.log("no throw"); } catch (e) { console.log("caught", (e as Error).message); }
try { c.createElement(0); console.log("no throw"); } catch (e) { console.log(e instanceof TypeError, (e as Error).message); }
console.log(c.liveCount());
`;

test("release: #[lith::fast] Lapis methods are direct scalar calls with no Value boxing", () => {
  const node = process.execPath;
  const prefix = execFileSync(node, ["tools/lith-native.mjs", "prefix"], { cwd: root, encoding: "utf8" }).trim();
  const env = { ...process.env, LITH_HOME: prefix };
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-lp5-"));
  // the real path, as the compiler sees it: the import below is relative, and macOS reaches its temporary directory by a link
  const dir = realpathSync(tmp.path);
  const entry = join(dir, "main.ts");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@lapisui/core", type: "module" }));
  const segments = relative(dir, join(root, "packages/lapis/src/host/protocol/segments.js")).replaceAll("\\", "/");
  writeFileSync(entry, scalarProgram(segments) + FAILURES);
  const output = join(dir, "program");
  // dev and release: the same direct entries; an Err and a panic are catchable TS errors, and the program goes on
  for (const mode of ["--dev", "--release"]) {
    const build = spawnSync(nativeLith(), ["build", mode, entry, "-o", output], { cwd: dir, env, encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(output, [], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "true\n1000\n1000 1001\n124875 true\ncycle lapis: invalid UiCommitSeg\ncaught Rust panic at lith boundary\ntrue lapis: unknown element kind 0\n1001\n", mode);
  }
  const work = join(dir, "ll");
  mkdirSync(work);
  const emit = spawnSync(nativeLith(), ["build", "--release", entry, "--emit", "ll", "-o", work], { cwd: dir, env, encoding: "utf8" });
  assert.equal(emit.status, 0, emit.stderr);
  const ll = readdirSync(work).filter((f) => f.endsWith(".ll")).map((f) => readFileSync(join(work, f), "utf8")).join("\n");
  const fn = (m) => ll.split(/\n(?=define )/).find((b) => b.startsWith("define ") && new RegExp(`call [^\\n]*@"?lithapp_lapis_LapisCompositor_${m}"?\\(ptr nonnull`).test(b)) ?? "";
  // the app module's direct entries: the receiver's data pointer and C registers, no argument array, out slot or isolate call
  for (const m of ["create_element", "parent", "first_child", "next_sibling", "set_style", "set_style_value", "value_set", "value_get"]) {
    const stub = fn(m);
    assert.notEqual(stub, "", m);
    assert.doesNotMatch(stub, /alloca \[|%args|%out/, m);
    assert.match(stub, /\(ptr nonnull %failed, ptr nonnull %\w+/, m);
  }
  console.log(fn("set_style_value"));
});
