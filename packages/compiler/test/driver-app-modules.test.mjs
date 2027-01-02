// Native app modules lith:native:<name> derived from the liblith.a manifest (driver/project/app-modules.ts, fe/spec/module-keys.ts):
//   manifest lines to modules and declaration text (static methods, opaque handles; lith:internal:system from the platform module table is skipped); abi lines with the same name and different versions error; the frontend registers them as platform modules
//   visible only to the package of the same name (ModuleKey and backend binding share nativeModuleKey, the content hash goes into the project fingerprint). End to end (lith:native:lapis from a real liblith.a) is in e2e-app-lapis.test.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { makeModuleKey } from "../src/hir/ids.ts";
import { appDeclarations, appModulesOf, writeAppModules } from "../src/driver/project/app-modules.ts";
import { readAbis } from "../src/driver/project/prefix.ts";
import { ModuleKeys, buildProjectSpec, nativeAppModuleKeys, nativeModuleKey, posixDirname, posixNormalize, projectConfigHash } from "../src/fe/spec/module-keys.ts";
import { defaultCompilerOptions } from "../src/fe/spec/required-options.ts";

const num = { kind: "number", repr: "f64" };
const fn = (m, sym, name, params, result, extra = {}) => ({ k: "fn", m, rt: 1, abi: "status-out", sym, name, params, result, ...extra });
const ROWS = [
  { k: "class", m: "lith:native:demo", rt: 1, name: "Host", size: 40, align: 8, dataOffset: 16, fields: [{ name: "ready", type: { kind: "bool" }, offset: 16, readonly: true }] },
  fn("lith:native:demo", "lithapp_demo_create_host", "createHost", [], { kind: "class", name: "Host" }),
  fn("lith:native:demo", "lithapp_demo_Host_mix", "mix", [{ name: "a", type: num }, { name: "t", type: num }], num, { class: "Host", static: true, constructor: false }),
  fn("lith:native:demo", "lithapp_demo_Host_set_vfs", "setVfs", [{ name: "vfs", type: { kind: "opaque" } }], { kind: "void" }, { class: "Host", static: false, constructor: false }),
  fn("lith:native:demo", "lithapp_demo_Host_tags", "tags", [], { kind: "array", value: { kind: "string" } }, { class: "Host", static: false, constructor: false }),
  // #[lith::fast]: a different calling convention, the same declaration
  fn("lith:native:demo", "lithapp_demo_Host_bump", "bump", [{ name: "n", type: { kind: "number", repr: "i32" } }], { kind: "number", repr: "u32" },
    { class: "Host", static: false, constructor: false, abi: "scalar" }),
  fn("lith:internal:system", "lithapp_lith_process_pid", "processPid", [], num),
  { k: "runtime", triple: "x" },
];

describe("driver/project/app-modules.ts: manifest to native app modules and declarations", () => {
  it("accepts byte windows and returns exact Uint8Array results", () => {
    const bytes = { kind: "bytes" };
    const [mod] = appModulesOf([
      fn("lith:native:demo", "lithapp_demo_copy", "copy", [{ name: "src", type: bytes }], bytes),
      fn("lith:native:demo", "lithapp_demo_read", "read", [], { kind: "async", value: bytes }),
    ]);
    const text = appDeclarations(mod);
    assert.match(text, /copy\(src: \(ArrayBuffer \| Uint8Array\)\): Uint8Array;/);
    assert.match(text, /read\(\): Promise<Uint8Array>;/);
    const [big] = appModulesOf([
      fn("lith:native:demo", "lithapp_demo_pipe", "pipe", [{ name: "delta", type: { kind: "bigint", repr: "i64" } }], { kind: "bigint", repr: "u64" }),
    ]);
    assert.match(appDeclarations(big), /pipe\(delta: bigint\): bigint;/);
  });

  it("grouped by m; lith:internal:system is generated from the manifest too", () => {
    const mods = appModulesOf(ROWS);
    assert.deepEqual(mods.map((m) => m.specifier), ["lith:internal:system", "lith:native:demo"]);
    assert.match(appDeclarations(mods[0]), /export function processPid\(\): number;/);
    const b = mods[1].bindings.find((x) => x.name === "mix");
    assert.equal(b.isStatic, true);
    assert.equal(b.className, "Host");
  });

  it("declarations: static methods are written static, opaque handles declare an Opaque class, fields follow the manifest's readonly", () => {
    const text = appDeclarations(appModulesOf(ROWS)[1]);
    assert.match(text, /^declare module "lith:native:demo" \{$/m);
    assert.match(text, /^  export class Opaque \{ private constructor\(\); private readonly __opaque: never; toString\(\): string; \}$/m);
    assert.match(text, /^    static mix\(a: number, t: number\): number;$/m);
    assert.match(text, /^    setVfs\(vfs: Opaque\): void;$/m);
    assert.match(text, /^    readonly ready: boolean;$/m);
    assert.match(text, /^    tags\(\): Array<string>;$/m);
    assert.match(text, /^    bump\(n: number\): number;$/m);
    assert.match(text, /^  export function createHost\(\): Host;$/m);
    // determinism: line order does not depend on manifest line order
    assert.equal(appDeclarations(appModulesOf([...ROWS].reverse())[1]), text);
  });

  it("a module not using opaque handles declares no Opaque; unknown type kinds and references to missing classes error", () => {
    const plain = appModulesOf([fn("lith:native:p", "lithapp_p_f", "f", [], num)]);
    assert.doesNotMatch(appDeclarations(plain[0]), /Opaque/);
    assert.throws(() => appModulesOf([fn("lith:native:p", "lithapp_p_f", "f", [], { kind: "rec" })]), /unknown type kind rec/);
    assert.throws(() => appModulesOf([fn("lith:native:p", "lithapp_p_f", "f", [], { kind: "class", name: "Nope" })]), /class Nope, which has no class row/);
    assert.throws(() => appModulesOf([fn("lith:x", "lithapp_p_f", "f", [], num)]), /invalid module specifier/);
    assert.throws(() => appModulesOf([fn("lith:native:p", "lithapp_p_f", "f", [], num, { abi: "registers" })]), /unknown entry ABI registers/);
  });

  it("writeAppModules: content addressed, the same manifest gives the same path, only a file that a power loss cut is written again, and none is flushed", () => {
    const files = new Map(), writes = [];
    const host = {
      join: (...p) => p.join("/"),
      readFileIfExists: (p) => files.has(p) ? new TextEncoder().encode(files.get(p)) : undefined,
      mkdirp: () => {},
      writeFileAtomic: (p, d, durable) => { writes.push(durable); files.set(p, new TextDecoder().decode(d)); },
    };
    const mods = appModulesOf(ROWS);
    const apps = writeAppModules(host, "/c", mods);
    assert.deepEqual(apps.map((app) => app.specifier), ["lith:native:demo"]);
    const [a] = apps;
    assert.match(a.file, /^\/c\/[0-9a-f]{32}\/lith-native-demo\.d\.ts$/);
    assert.equal(files.get(a.file), appDeclarations(mods[1]));
    assert.deepEqual(writeAppModules(host, "/c", mods), apps);
    assert.deepEqual(writes, [false]);
    const text = files.get(a.file);
    for (const cut of ["", text.slice(0, 40), "\0".repeat(text.length)]) {
      files.set(a.file, cut);
      assert.deepEqual(writeAppModules(host, "/c", mods), apps);
      assert.equal(files.get(a.file), text);
    }
  });
});

describe("driver/project/prefix.ts: the abi line of the manifest", () => {
  it("same name and version merge; same name with different versions errors", () => {
    const abi = (name, v) => ({ k: "abi", name, v });
    assert.deepEqual([...readAbis([abi("lith", 2), abi("wire", 7), abi("wire", 7)], "x.a")], [["lith", 2], ["wire", 7]]);
    assert.throws(() => readAbis([abi("wire", 7), abi("wire", 8)], "x.a"), /abi wire has two versions in the manifest section of .*: 7 and 8/);
  });
});

function memoryFs(map) {
  const files = new Map(Object.entries(map).map(([p, t]) => [posixNormalize(p), t]));
  const dirs = new Set(["/"]);
  for (const p of files.keys()) for (let d = posixDirname(p); !dirs.has(d); d = posixDirname(d)) dirs.add(d);
  return {
    readFileUtf8: (p) => files.get(posixNormalize(p)),
    readFileBytes: (p) => { const text = files.get(posixNormalize(p)); return text === undefined ? undefined : new TextEncoder().encode(text); },
    fileExists: (p) => files.has(posixNormalize(p)),
    directoryExists: (p) => dirs.has(posixNormalize(p)),
    realpath: (p) => posixNormalize(p),
  };
}

describe("fe/spec/module-keys.ts: registration and visibility of native app modules", () => {
  const fs = memoryFs({
    "/std/lib/lib.esnext.d.ts": "", "/std/src/index.ts": "", "/std/internal-system.d.ts": "",
    "/cache/h/app-lapis.d.ts": "declare module \"lith:native:lapis\" {}\n",
    "/app/package.json": "{\"name\":\"demo\"}", "/app/src/main.ts": "",
    "/app/node_modules/lapis/package.json": "{\"name\":\"lapis\"}", "/app/node_modules/lapis/src/host.ts": "",
  });
  const config = { configFile: "/app/tsconfig.json", fileNames: ["/app/src/main.ts"], options: defaultCompilerOptions(), errors: [], spans: {}, libFiles: ["/std/lib/lib.esnext.d.ts"] };
  const build = (hash) => buildProjectSpec(
    { tsconfigPath: "/app/tsconfig.json", stdRoot: "/std", appModules: [{ specifier: "lith:native:lapis", file: "/cache/h/app-lapis.d.ts", hash }] },
    config, defaultCompilerOptions(), fs,
  ).spec;

  it("the checker paths point to the generated declarations; ModuleKey and the backend binding share nativeModuleKey", () => {
    const spec = build("aa");
    assert.equal(spec.platformFiles.get("lith:native:lapis"), "/cache/h/app-lapis.d.ts");
    assert.equal(nativeModuleKey("lith:native:lapis"), makeModuleKey("lith", "native:lapis"));
    assert.equal(nativeModuleKey("lith:internal:system"), makeModuleKey("lith", "internal:system"));
    assert.equal(nativeModuleKey("lith:nope"), undefined);
    const keys = new ModuleKeys(spec, fs);
    assert.equal(keys.keyOf("/cache/h/app-lapis.d.ts"), makeModuleKey("lith", "native:lapis"));
    assert.equal(keys.roleOf("/cache/h/app-lapis.d.ts"), "platform");
  });

  it("visible only to the package of the same name: files in the lapis package can import it, other packages report TSS1038", () => {
    const keys = new ModuleKeys(build("aa"), fs);
    assert.equal(keys.checkImport("/app/node_modules/lapis/src/host.ts", "lith:native:lapis", "/cache/h/app-lapis.d.ts", 1, 2), undefined);
    const d = keys.checkImport("/app/src/main.ts", "lith:native:lapis", "/cache/h/app-lapis.d.ts", 1, 2);
    assert.equal(d?.code, "TSS1038");
    assert.match(d.message, /native module of package 'lapis'/);
  });

  it("set of ModuleKeys of native app modules (basis of TSS1085): lith:internal:system from the table and registered packages, without lith:* platform modules", () => {
    const keys = nativeAppModuleKeys(build("aa"));
    assert.deepEqual([...keys].sort(), [makeModuleKey("lith", "native:lapis"), makeModuleKey("lith", "internal:system")].sort());
    assert.ok(!keys.has(makeModuleKey("lith", "fs")));
  });

  it("the project fingerprint hashes declaration content, not the paths where the driver writes the files", () => {
    assert.notEqual(projectConfigHash(build("aa")), projectConfigHash(build("bb")));
    assert.equal(projectConfigHash(build("aa")), projectConfigHash(build("aa")));
  });
});

it("module ownership follows metadata in either order and participates in cache identity", () => {
  const row = { k: "module", m: "lith:native:db", source: "lith:native:demo", owner: "@typelith/db" };
  const mods = appModulesOf([...ROWS, row]);
  const direct = appModulesOf([...ROWS, { k: "module", m: row.source, owner: row.owner }]);
  assert.equal(direct[1].ownerPackage, row.owner);
  assert.throws(() => appModulesOf([...ROWS, { ...row, source: "lith:native:other", m: row.source }]), /name collision/);
  assert.deepEqual(mods, appModulesOf([row, ...ROWS]));
  const host = { join: (...p) => p.join("/"), readFileIfExists: () => undefined, mkdirp() {}, writeFileAtomic() {} };
  const [file] = writeAppModules(host, "/cache", mods);
  assert.equal(file.specifier, row.m);
  assert.equal(file.ownerPackage, row.owner);
  const fs = memoryFs({
    [file.file]: appDeclarations(mods[1]),
    "/app/package.json": '{"name":"db"}', "/app/main.ts": "",
    "/app/pkg/package.json": '{"name":"@typelith/db"}', "/app/pkg/index.ts": "",
  });
  const options = defaultCompilerOptions();
  const config = { configFile: "/app/tsconfig.json", fileNames: ["/app/main.ts"], options, errors: [], spans: {}, libFiles: [] };
  const build = (ownerPackage) => buildProjectSpec({
    tsconfigPath: config.configFile, stdRoot: "/std", appModules: [{ ...file, ownerPackage }],
  }, config, options, fs).spec;
  const keys = new ModuleKeys(build(file.ownerPackage), fs);
  assert.equal(keys.checkImport("/app/pkg/index.ts", row.m, file.file, 0, 0), undefined);
  assert.equal(keys.checkImport("/app/main.ts", row.m, file.file, 0, 0)?.code, "TSS1038");
  assert.notEqual(projectConfigHash(build("db")), projectConfigHash(build(row.owner)));
  assert.throws(() => appModulesOf([...ROWS, row, { ...row, owner: "db" }]), /duplicate native module/);
  assert.throws(() => appModulesOf([...ROWS, { ...row, owner: "" }]), /invalid native owner/);
});

it("the Swift glue of all modules is compiled as one Swift module, and two copies of one package once", async () => {
  const { nativeRequirements } = await import("../src/driver/project/app-modules.ts");
  const { buildSwift } = await import("../src/driver/toolchain/swift.ts");
  const row = (module, swiftSources) => ({ platform: "macos", module, requires: { swiftSources } });
  const bindings = new Map([
    ["old", row("Old", ["gen/Old.gen.swift"])], ["new", row("New", ["gen/another name.swift"])], ["copy", row("New", ["gen/another name.swift"])],
    ["bad", row("Bad", ["a.swift", "b.swift"])], ["unnamed", row(undefined, ["gen/New.gen.swift"])],
  ]);
  const runs = [];
  const host = { platform: "darwin", arch: "arm64", readFile: (f) => new TextEncoder().encode(f.startsWith("/copy/") ? "/new/gen/another name.swift" : f), join: (...p) => p.join("/"),
    runTool: (_, args) => { runs.push(args); return Promise.resolve({ status: 0, stdout: "/x/bin/swiftc", stderr: "" }); } };
  const needs = (...names) => {
    const modules = new Map(names.map((n) => [makeModuleKey(n, "x.gen.ts"), { file: `/${n}/x.gen.ts`, native: bindings.get(n) }]));
    return nativeRequirements(host, modules, new Set(modules.keys()), "macos", new Set());
  };
  const { linkFlags } = await buildSwift(host, needs("old", "new", "copy"), undefined, "/work");
  assert.deepEqual(runs[0].filter((a) => a.endsWith(".swift")), ["/copy/gen/another name.swift", "/old/gen/Old.gen.swift"]);
  assert.ok(linkFlags.every((f) => !f.includes("-u,")), "nothing names the classes to the linker");
  for (const name of ["bad", "unnamed"]) assert.throws(() => needs(name), /Swift glue is one source of a named module/);
});

it("nativeRequirements includes link frameworks of reached non-base shards", async () => {
  const { nativeRequirements } = await import("../src/driver/project/app-modules.ts");
  const host = { join: (...p) => p.join("/"), frontendFs: {} };
  const shards = {
    slots: new Map([
      ["runtime", { always: true, provides: [], requires: [] }],
      ["runtime-camera", { always: false, provides: ["lith:native:camera"], requires: ["runtime"] }],
    ]),
    rows: [
      { k: "link", os: "macos", framework: "Foundation", shard: "runtime" },
      { k: "link", os: "macos", framework: "AVFoundation", shard: "runtime-camera" },
      { k: "link", os: "ios", framework: "UIKit", shard: "runtime-camera" },
    ],
  };
  assert.deepEqual(nativeRequirements(host, new Map(), new Set(["lith:native:camera"]), "macos", new Set(), undefined, shards).get("frameworks"), ["AVFoundation"]);
  assert.equal(nativeRequirements(host, new Map(), new Set(), "macos", new Set(), undefined, shards).get("frameworks"), undefined);
});

it("tracked nativeRequirements and digestReads.readFileBytes invalidate ProgramGraph on binding/Swift/asset changes", async () => {
  const { nativeRequirements } = await import("../src/driver/project/app-modules.ts");
  const { digestReads, programSources, sourceReads } = await import("../src/driver/cache/program.ts");
  const { sha256Bytes } = await import("../src/hir/shared/hash.ts");
  const enc = new TextEncoder();
  const files = new Map([
    ["/app/src/main.ts", enc.encode("export const x = 1;\n")],
    ["/app/assets/icon.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])],
    ["/app/node_modules/cap/index.ts", enc.encode("export const c = 1;\n")],
    ["/app/node_modules/cap/bridge.swift", enc.encode("public func ping() {}\n")],
  ]);
  const frontendFs = {
    readFileUtf8: (p) => files.has(p) ? new TextDecoder().decode(files.get(p)) : undefined,
    readFileBytes: (p) => files.get(p),
    fileExists: (p) => files.has(p),
    directoryExists: (p) => [...files.keys()].some((k) => k.startsWith(p + "/")),
    realpath: (p) => p,
  };
  const host = {
    join: (...ps) => ps.join("/").replace(/\/+/g, "/"),
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    readFileIfExists: (p) => files.get(p),
    frontendFs,
  };
  const reads = sourceReads();
  const tracked = digestReads(frontendFs, reads);
  tracked.readFileUtf8("/app/src/main.ts");
  tracked.readFileUtf8("/app/node_modules/cap/index.ts");
  // Binary asset read ONLY via readFileBytes (no prior readFileUtf8):
  tracked.readFileBytes("/app/assets/icon.png");
  assert.equal(reads.files.get("/app/assets/icon.png"), sha256Bytes(files.get("/app/assets/icon.png")));

  const modules = new Map([
    [makeModuleKey("app", "src/main.ts"), { file: "/app/src/main.ts" }],
    [makeModuleKey("cap", "index.ts"), { file: "/app/node_modules/cap/index.ts", native: { platform: "macos", module: "Bridge", requires: { frameworks: ["AppKit"], swiftSources: ["bridge.swift"] } } }],
  ]);
  const reachable = new Set([makeModuleKey("app", "src/main.ts"), makeModuleKey("cap", "index.ts")]);
  nativeRequirements(host, modules, reachable, "macos", new Set(), { fs: tracked, absent: reads.absent });
  assert.ok(reads.files.has("/app/node_modules/cap/index.ts"));
  assert.ok(reads.files.has("/app/node_modules/cap/bridge.swift"));

  const ps = programSources(host, "/app", new Map([["@std", "/std"]]));
  const graph = ps.capture(reads, []);
  assert.ok(graph !== undefined);
  assert.equal(ps.matches(graph), true);

  // Modifying binary asset invalidates ProgramGraph
  files.set("/app/assets/icon.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2]));
  assert.equal(ps.matches(graph), false);
  files.set("/app/assets/icon.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]));
  assert.equal(ps.matches(graph), true);

  // Modifying Swift source invalidates ProgramGraph
  files.set("/app/node_modules/cap/bridge.swift", enc.encode("public func ping() { print(1) }\n"));
  assert.equal(ps.matches(graph), false);
  files.set("/app/node_modules/cap/bridge.swift", enc.encode("public func ping() {}\n"));
  assert.equal(ps.matches(graph), true);

  files.set("/app/node_modules/cap/index.ts", enc.encode("export const c = 2;\n"));
  assert.equal(ps.matches(graph), false);
});

it("dispatchPluginCommand does not leave an orphan binary in cur/cmd/<digest> when cmd entry was not written", async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync, statSync, renameSync, linkSync, chmodSync, appendFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const { tmpdir } = await import("node:os");
  const { dirname, join, resolve } = await import("node:path");
  const { dispatchPluginCommand } = await import("../src/driver/project/plugin-command.ts");

  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-cmd-orphan-")));
  try {
    mkdirSync(join(dir, "std"), { recursive: true });
    writeFileSync(join(dir, "base-tsconfig.json"), "{}");
    mkdirSync(join(dir, "plug"), { recursive: true });
    writeFileSync(join(dir, "plug/package.json"), JSON.stringify({ name: "plug", type: "module", lith: { commands: { hi: "./cmd.ts" } } }));
    writeFileSync(join(dir, "plug/cmd.ts"), "export function run(): number { return 0; }\n");
    const app = join(dir, "app");
    mkdirSync(join(app, "node_modules/plug"), { recursive: true });
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", dependencies: { plug: "file:../plug" } }));
    writeFileSync(join(app, "node_modules/plug/package.json"), JSON.stringify({ name: "plug", type: "module", lith: { commands: { hi: "./cmd.ts" } } }));
    writeFileSync(join(app, "node_modules/plug/cmd.ts"), "export function run(): number { return 0; }\n");
    const tool = (n) => { const p = join(dir, n); writeFileSync(p, n); return p; };
    const cacheDir = join(dir, "cache");
    const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
    let tmpSeq = 0;
    const writeAtomic = (p, data) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); };
    const frontendFs = {
      fileExists: (p) => { try { return statSync(p).isFile(); } catch { return false; } },
      directoryExists: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
      dirExists: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
      realpath: (p) => { try { return realpathSync(p); } catch { return resolve(p); } },
      readFileUtf8: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } },
      readFileText: (p) => readFileSync(p, "utf8"),
      readFileBytes: (p) => { try { return new Uint8Array(readFileSync(p)); } catch { return undefined; } },
      readDir: (p) => readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory(), isSymbolicLink: e.isSymbolicLink() })),
    };
    const host = {
      platform: process.platform,
      keepPrivate: () => "private",
      arch: process.arch,
      stdRoot: join(dir, "std"),
      baseTsconfig: join(dir, "base-tsconfig.json"),
      frontendFs,
      cwd: () => app,
      env: () => undefined,
      stderr: () => {},
      join,
      resolve,
      exists: (p) => existsSync(p),
      mkdirp: (p) => mkdirSync(p, { recursive: true }),
      makeTempDir: (prefix) => mkdtempSync(join(dir, prefix)),
      removeDir: (p) => rmSync(p, { recursive: true, force: true }),
      readFile: (p) => new Uint8Array(readFileSync(p)),
      readFileIfExists: (p) => { try { return new Uint8Array(readFileSync(p)); } catch { return undefined; } },
      writeFile: (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); },
      fileSha256: (p) => sha256(readFileSync(p)),
      treeHash: (p) => sha256(p),
      run: (_cmd, args) => { if (_cmd === "chmod") chmodSync(args[1], 0o700); return { status: 0, stdout: "", stderr: "" }; },
      defaultCacheDir: () => cacheDir,
      toolchainOverrides: () => ({ liblith: tool("liblith.a"), allocator: tool("alloc.o"), linker: tool("ld") }),
      cacheInputs: () => ({ checker: "t", libllvm: "l", stdLibDts: "s", feSource: "f", llvmSource: "v", options: "o" }),
      cacheFs: {
        temp: (p) => `${p}.tmp-${++tmpSeq}`,
        rename: (a, b) => { mkdirSync(dirname(b), { recursive: true }); renameSync(a, b); },
        link: (a, b) => linkSync(a, b),
        remove: (p) => rmSync(p, { recursive: true, force: true }),
        list: (p) => readdirSync(p).map((name) => ({ name, changed: Date.now() })),
        appendSize: (p, n) => { mkdirSync(dirname(p), { recursive: true }); if (n > 0) appendFileSync(p, Buffer.alloc(n)); return existsSync(p) ? statSync(p).size : 0; },
      },
      writeFileAtomic(path, data) {
        if (path.includes("/cmd/") && /\/cmd\/[0-9a-f]{2}\/[0-9a-f]{64}/.test(path)) throw new Error("EROFS");
        writeAtomic(path, data);
      },
    };
    const code = await dispatchPluginCommand(host, ["hi"], async (argv, sources) => {
      const out = argv[argv.indexOf("-o") + 1];
      writeAtomic(out, new TextEncoder().encode("binary-bytes"));
      sources.files.set(join(app, "node_modules/plug/cmd.ts"), "a".repeat(64));
      return 0;
    }, async () => 0);
    assert.equal(code, 0);
    const cmdDir = join(cacheDir, "lith-tier0/v3/cur/cmd");
    const orphans = existsSync(cmdDir)
      ? readdirSync(cmdDir, { withFileTypes: true }).filter((e) => e.isFile())
      : [];
    assert.deepEqual(orphans, [], "no unindexed orphan executable may be published when cmd entry write did not land");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
