import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { runCli } from "../src/driver/cli.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runtimeLibraries, linkRows, installedIndex, selectShards, shardFiles, rustTriple } from "../src/driver/project/prefix.ts";
import { linkArgs } from "../src/driver/toolchain/link.ts";
import { parseLicenses } from "../src/util/licenses.ts";
import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { hotSymbols, onlyNamed } from "./support/hot-symbols.mjs";

const root = resolve(import.meta.dirname, "../../..");
const triple = rustTriple(process.platform, process.arch);
const prefix = join(root, "out/toolchain", triple);
const host = () => createNodeCliHost({ ...process.env, LITH_HOME: prefix });
/** Makes `h` say why each shard is linked, and returns what it wrote to stderr: the message of a failed comparison. */
function shardReasons(h) {
  let said = "";
  const { env } = h;
  h.env = name => name === "LITH_TIMING" ? "1" : env(name);
  h.stderr = text => { said += text; };
  return () => said;
}

test("check with real macros and a native import opens no archives", async () => {
  const h = host();
  const reads = [];
  for (const method of ["readFile", "readFileIfExists", "fileSha256"]) {
    const read = h[method];
    h[method] = (file, ...args) => {
      if (file.endsWith(".a")) reads.push(file);
      return read(file, ...args);
    };
  }
  assert.equal(await runCli(h, ["check", "--project", join(root, "examples/lapis-motion/tsconfig.json"), "--jobs", "2"]), 0);
  assert.deepEqual(reads, []);
});

test("the installed runtime and Lapis closures are disjoint by slot, missing shards fail offline", () => {
  const h = host();
  const index = installedIndex(h, {});
  assert.ok(index.rows.some(r => r.k === "feature" && r.name === "hot"));
  for (const [needs, expected] of [
    [[], ["runtime"]],
    [["lith:native:db_sqlite"], ["runtime"]],
    [["lith:native:image"], ["runtime"]],
    [["lith:native:quickjs"], ["runtime", "runtime-quickjs"]],
    [["lith:native:lapis"], ["runtime", "runtime-lapis"]],
  ]) {
    const selected = selectShards(index, new Set(needs));
    assert.deepEqual([...selected.keys()], expected);
    const files = shardFiles(h, index, selected);
    assert.equal(files.length, expected.length);
    assert.equal(files[0], join(index.dir, "shards/runtime.a"));
    for (const file of files) {
      const absent = { ...h, exists: path => path !== file };
      assert.throws(() => shardFiles(absent, index, selected), /LITH-TC-002.*\n.*\n.*lith toolchain prepare/);
    }
  }
});

test("the lockfile keeps renamed provider crates and prebuild dependencies in Cargo order", () => {
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
  const packages = [...lock.matchAll(/^name = "([^"]+)"$/gm)].map(m => m[1]);
  assert.deepEqual(packages, packages.toSorted());
  const deps = lock.split('name = "lith-prebuild"')[1].split("dependencies = [")[1].split("]")[0];
  const providers = [...deps.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.ok(providers.includes("lapis-av"));
  assert.deepEqual(providers, providers.toSorted());
});

test("Linux Lapis only selects the AV shared library for media imports", t => {
  if (process.platform !== "linux") return t.skip("requires Linux: only that prefix has these shards");
  const index = installedIndex(host(), {});
  for (const media of [false, true]) {
    const needs = new Set(["lith:native:lapis"]);
    if (media) needs.add("lith:native:av");
    const selected = selectShards(index, needs);
    assert.equal(selected.has("runtime-lapis"), true);
    const rows = index.rows.filter(row => selected.has(row.shard) && (typeof row.m !== "string" || needs.has(row.m)));
    const files = runtimeLibraries({ ...host(), exists: () => true }, {}, triple, linkRows(rows), "/app/main");
    assert.equal(files.some(f => f.to === "/app/liblapis_av.so"), media);
  }
});

test("only Node-API programs request the extraction anchor and generated platform table", () => {
  const dir = join(root, "crates/lith-core/src/napi/exports");
  for (const [platform, file] of [["darwin", "napi.macos.sym"], ["linux", "napi.elf.list"], ["win32", "napi.win.def"]]) {
    const tc = { platform, systemLibs: [], allocator: "alloc.o", liblith: "core.a" };
    const args = options => linkArgs(options, ["app.o"], "app", [], platform).join(" ");
    assert.doesNotMatch(args(tc), /NAPI|napi\./);
    const linked = args({ ...tc, napiExports: dir });
    assert.match(linked, /LITH_NAPI_SYM_ANCHOR/);
    assert.ok(linked.includes(join(dir, file)));
    assert.equal(readFileSync(join(dir, file), "utf8").match(/^\s*_?(?:napi_|node_api_)/gm).length, 156); // Node-API 10
  }
});

test("SQLite and Temporal/Intl link from runtime.a without pulling runtime-lapis.a", async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "runtime-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(root, "packages/db");
  const project = join(dir, "tsconfig.json");
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "db-shards", type: "module", dependencies: { "@typelith/db": "file:" + db },
  }));
  writeFileSync(project, JSON.stringify({
    extends: join(root, "examples/tsconfig.base.json"),
    compilerOptions: { paths: { "@typelith/db/sqlite": [join(db, "src/sqlite/native.ts")] } },
    files: ["main.ts"],
  }));
  writeFileSync(join(dir, "main.ts"), 'import { nativeSqliteDriver } from "@typelith/db/sqlite"; console.log(!!nativeSqliteDriver(":memory:"));\n');
  const h = host();
  const linked = [];
  const run = h.runTool;
  h.runTool = (cmd, args) => {
    linked.push(...args.filter(a => a.endsWith(".a")).map(a => a.split("/").at(-1)));
    return run(cmd, args);
  };
  assert.equal(await runCli(h, ["build", "--project", project, "--release", "--jobs", "2", "-o", join(dir, "app")]), 0);
  assert.deepEqual(linked.sort(), ["runtime.a"]);

  for (const name of ["temporal-t262-zones", "dev-intl-number-data"]) {
    const hIntl = host();
    const linkedIntl = [];
    const runIntl = hIntl.runTool;
    hIntl.runTool = (cmd, args) => {
      linkedIntl.push(...args.filter(a => a.endsWith(".a")).map(a => a.split("/").at(-1)));
      return runIntl(cmd, args);
    };
    assert.equal(await runCli(hIntl, ["build", join(root, "tests/trace/own", name + ".ts"), "--jobs", "2", "-o", join(dir, name)]), 0);
    assert.deepEqual(linkedIntl, ["runtime.a"], name);
  }
});

test("an Android library without Lapis has what the JVM looks up in it", async t => {
  const { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "android-start-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The archives of this machine under the name of Android, for the link is only recorded. A function of the Lapis shard stands for JNI_OnLoad.
  const target = triple.split("-")[0] + "-linux-android", from = join(prefix, "lib/lith", triple), to = join(dir, "lib/lith", target);
  mkdirSync(to, { recursive: true });
  for (const file of ["shards", "lithalloc.o", "exports"]) symlinkSync(join(from, file), join(to, file));
  for (const name of ["std", "tsconfig"]) symlinkSync(join(prefix, "lib/lith", name), join(dir, "lib/lith", name));
  const manifest = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8"));
  writeFileSync(join(to, "manifest.json"), JSON.stringify({ ...manifest, target }));
  const all = JSON.parse(readFileSync(join(from, "abi-manifest.json"), "utf8"));
  // The name as the objects of these archives have it. Android's are ELF and have the name of C; Mach-O puts an underscore before it.
  const entry = (process.platform === "darwin" ? "_" : "") + all.find(row => row.k === "fn" && row.shard === "runtime-lapis").sym;
  const rows = all.filter(row => row.k !== "link").map(row => row.k === "runtime" ? { ...row, triple: target } : row);
  writeFileSync(join(to, "abi-manifest.json"), JSON.stringify([...rows, { k: "link", os: "android", export: entry, shard: "runtime-lapis" }]));
  const ndk = join(dir, "ndk");
  // On Linux arm64 our own clang links, and looks there for the one directory with the libraries of the NDK's
  mkdirSync(join(ndk, "toolchains/llvm/prebuilt/linux-x86_64/lib/clang/1"), { recursive: true });
  writeFileSync(join(dir, "main.ts"), 'console.log("no window");\n');
  for (const [form, shards] of [["library", ["runtime-lapis.a", "runtime.a"]], ["binary", ["runtime.a"]]]) {
    const h = createNodeCliHost({ ...process.env, LITH_HOME: dir, ANDROID_NDK_HOME: ndk });
    const { exists } = h, links = [];
    h.exists = path => path.startsWith(ndk) || exists(path);
    h.runTool = (_, args) => { links.push(args); return { status: 0, stdout: "", stderr: "" }; };
    const said = shardReasons(h);
    assert.equal(await runCli(h, ["build", join(dir, "main.ts"), "--target", target, "--entry", form, "--jobs", "2", "-o", join(dir, form)]), 0, said());
    const args = links.find(args => args.includes(join(dir, form)));
    assert.deepEqual(args.filter(arg => arg.endsWith(".a")).map(arg => arg.split("/").at(-1)).sort(), shards, form + ": " + said());
    assert.equal(args.includes("-Wl,-u," + entry), form === "library");
  }
});

test("release keeps program debug info without extracting the development transport", async t => {
  await checkPlainRelease(t, "awfy/bounce", "Bounce true 1331\n");
});

test("release Base64 bindings keep no function of HTTP, TLS or crypto providers", async t => {
  const fixture = "own/uint8-base64";
  // Its byte stream reaches the native pipe, and the runtime archive's codegen units mix that with the network code: the
  // linker still extracts those objects, and their tables and debug records cost size. Section GC drops their functions.
  await checkPlainRelease(t, fixture, readFileSync(join(root, "tests/trace", fixture + ".expected"), "utf8"), { extracts: true });
});

test("release digests do not extract HTTP or TLS", async t => {
  const fixture = "own/lith-crypto-digest";
  await checkPlainRelease(t, fixture, readFileSync(join(root, "tests/trace", fixture + ".expected"), "utf8"), { crypto: true });
});

test("a release Lapis program holds no development code", async t => {
  if (process.platform === "win32") return t.skip("requires Linux or macOS: the symbols are read with nm");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "lapis-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exe = join(dir, "app");
  assert.equal(await runCli(host(), ["build", "--project", join(root, "examples/lapis-motion/tsconfig.json"),
    "--release", "--jobs", "2", "-o", exe]), 0);
  assert.deepEqual(hotSymbols(execFileSync("nm", ["-C", exe], { encoding: "utf8", maxBuffer: 64 << 20 })), []);
});

// A runtime of an older version or without its development half names no entry of a debugger.
test("a custom archive without a debugger or without hot reload is refused for inspection alone", async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { ar, elf, enc } = await import("./support/archive-builder.mjs");
  const dir = mkdtempSync(join(tmpdir(), "custom-inspect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "main.ts");
  writeFileSync(entry, "console.log(1);\n");
  const archive = (name, ...more) => {
    const rows = [{ k: "runtime", triple, layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] }, abi: checkoutAbi },
      ...more];
    const file = join(dir, name);
    writeFileSync(file, ar([{ name: "rt.o", data: elf([{ name: ".lith_manifest", data: enc(rows.map(row => JSON.stringify(row)).join("\n") + "\n") }]) }]));
    return file;
  };
  const refused = async args => {
    const h = host();
    let error = "";
    h.stderr = text => { error += text; };
    assert.equal(await runCli(h, args), 1, args.join(" "));
    assert.match(error, /was built without the parts that an inspected program needs/);
  };
  const hot = { k: "feature", name: "hot" }, debug = { k: "debugger", symbol: "lith_debug_runtime" };
  await refused(["dev", entry, "--inspect", "--lib", archive("hot.a", hot)]);
  await refused(["dev", entry, "--inspect", "--lib", archive("debugger.a", debug)]);
  assert.equal(await runCli(host(), ["check", entry, "--lib", archive("both.a", hot, debug)]), 0);
});

// Code of the crates that only networking and cryptography need. `\b` keeps `string::` from counting as `ring::`.
const PROVIDERS = /\b(?:rustls|tokio_rustls|webpki|ring|hyper|hyper_util|h2|lith_crypto)::|ring_core/;

async function checkPlainRelease(t, fixture, expected, { crypto = false, extracts = false } = {}) {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "plain-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = fixture.split("/").at(-1);
  const exe = join(dir, name);
  const h = host();
  const why = shardReasons(h);
  const run = h.runTool;
  const trace = join(dir, "members.tsv");
  let linked = false;
  h.runTool = (cmd, args) => {
    // The link only: macOS also runs dsymutil on the program.
    if (args[args.indexOf("-o") + 1] !== exe) return run(cmd, args);
    linked = true;
    const shards = args.filter(a => a.endsWith(".a")).map(a => a.split("/").at(-1));
    assert.deepEqual(shards.sort(), ["runtime.a"], why());
    return run(cmd, process.platform === "linux" ? [...args, "-Wl,--why-extract=" + trace] : args);
  };
  assert.equal(await runCli(h, ["build", join(root, "tests/trace", fixture + ".ts"), "--release",
    "--jobs", "2", "--no-cache", "-o", exe]), 0, why());
  assert.ok(linked, "no link command was seen");
  assert.equal(execFileSync(exe, { encoding: "utf8" }), expected);
  if (process.platform !== "win32") {
    const nm = execFileSync("nm", ["-C", exe], { encoding: "utf8", maxBuffer: 64 << 20 });
    assert.deepEqual(hotSymbols(nm), []);
    if (!crypto) assert.deepEqual(onlyNamed(nm.split("\n").filter(line => /^[0-9a-f]+ [tTwW] /.test(line)).join("\n"), PROVIDERS), []);
  }
  if (process.platform === "linux") {
    const members = readFileSync(trace, "utf8");
    assert.match(members, /runtime\.a\(/);
    assert.doesNotMatch(members, /lith_dev_transport|lith_hot|lith_core_napi|LITH_NAPI_SYM_ANCHOR/);
    if (extracts) return;
    if (!crypto) assert.doesNotMatch(members, /lith_crypto|ring_core/);
    assert.doesNotMatch(members, /lith::rt::http::|lith_io::http_client::|rustls::/);
    if (crypto) return;
    // Section GC can remove all live crypto symbols and still retain a C
    // compilation unit. Check the debug records independently of the link map.
    const info = execFileSync("readelf", ["--debug-dump=info", exe], { encoding: "utf8", maxBuffer: 64 << 20 });
    const units = info.split("DW_TAG_compile_unit").slice(1).map(unit => unit.match(/DW_AT_name.*$/m)?.[0]);
    assert.ok(units.some(unit => unit?.includes(name + ".ts")));
    assert.deepEqual(units.filter(name => name && /ring-[0-9]|lith_crypto|[/\\]crypto[/\\](?!.*\.ts$)/.test(name)), []);
  }
}

// Synthetic two-level catalog: core (always) holds a member that calls into the optional, provider-less intl shard.
async function closureIndex(tables) {
  const { encodeSymbolIndex } = await import("../src/driver/toolchain/archive.ts");
  const slot = (always, requires, path) => ({ path: "shards/" + path + ".a", symbols: "shards/" + path + ".symbols.bin",
    sha256: path, always, requires, provides: [], nativeLibs: [] });
  const slots = new Map([["vendor", slot(true, [], "vendor")], ["core", slot(true, ["vendor"], "core")],
    ["intl", slot(false, ["core"], "intl")], ["sqlite", slot(false, ["core"], "sqlite")]]);
  const files = new Map([...slots].map(([key, d]) => ["/p/" + d.symbols, encodeSymbolIndex(tables[key] ?? [])]));
  const h = { join: (...parts) => parts.join("/"), exists: file => files.has(file), readFile: file => files.get(file) };
  return { h, index: { dir: "/p", target: "t", slots } };
}

test("symbol index round-trips names, empty members and non-ASCII symbols", async () => {
  const { encodeSymbolIndex, decodeSymbolIndex } = await import("../src/driver/toolchain/archive.ts");
  const members = [{ defined: ["a", "名字"], undefined: ["b"] }, { defined: [], undefined: [] }, { defined: ["b"], undefined: ["a", "名字"] }];
  const index = decodeSymbolIndex(encodeSymbolIndex(members), "t");
  assert.equal(index.members, 3);
  for (const [m, want] of members.entries()) {
    assert.deepEqual([...index.definitions(m)].map(n => index.name(n)), want.defined);
    assert.deepEqual([...index.references(m)].map(n => index.name(n)), want.undefined);
  }
  const find = name => index.find(new TextEncoder().encode(name));
  assert.deepEqual([find("a"), find("b"), find("名字"), find("c"), find("")], [0, 2, 0, -1, -1]);
  const bytes = encodeSymbolIndex(members);
  assert.throws(() => decodeSymbolIndex(bytes.subarray(0, bytes.length - 4), "t"), /invalid shard symbol index t: size/);
});

test("selected providers precede core even when the catalog lists core first", async () => {
  const { linkShards } = await import("../src/driver/project/prefix.ts");
  const member = (name, ...refs) => ({ defined: [name], undefined: refs });
  const { h, index } = await closureIndex({
    core: [member("shared")], intl: [member("shared", "db"), member("pullIntl")], sqlite: [member("db")],
  });
  for (const desc of index.slots.values()) desc.sha256 += "-collision";
  const roots = new Map([["vendor", ""], ["core", ""], ["intl", ""]]);
  assert.ok(linkShards(h, index, roots, { defined: [], undefined: ["shared"] }).has("sqlite"));
  roots.delete("intl");
  for (const refs of [["pullIntl", "shared"], ["shared", "pullIntl"]]) {
    assert.ok(linkShards(h, index, roots, { defined: [], undefined: refs }).has("sqlite"), refs.join(","));
  }
});

test("extended ELF64 section count preserves symbol references", async () => {
  const { elf, enc } = await import("./support/archive-builder.mjs");
  const { objectSymbols } = await import("../src/driver/toolchain/archive.ts");
  const symbols = Buffer.alloc(48);
  symbols.writeUInt32LE(1, 24);
  symbols[28] = 16;
  const obj = Buffer.from(elf([{ name: ".strtab", data: enc("\0ext\0") }, { name: ".symtab", data: symbols }]));
  const sh = Number(obj.readBigUInt64LE(40));
  obj.writeUInt16LE(0, 60);
  obj.writeBigUInt64LE(4n, sh + 32);
  obj.writeUInt32LE(2, sh + 3 * 64 + 4);
  obj.writeUInt32LE(2, sh + 3 * 64 + 40);
  assert.deepEqual(objectSymbols(obj).undefined, ["ext"]);
});

test("link closure follows extracted members into a shard no module key names", async () => {
  const { linkShards } = await import("../src/driver/project/prefix.ts");
  const { h, index } = await closureIndex({
    core: [{ defined: ["calendar_method", "other"], undefined: ["icu_calendar"] }, { defined: ["db_bridge"], undefined: ["sqlite3_open"] }],
    intl: [{ defined: ["icu_calendar"], undefined: ["icu_data_helper"] }, { defined: ["icu_data_helper"], undefined: [] }],
    sqlite: [{ defined: ["sqlite3_open"], undefined: [] }],
  });
  const roots = new Map([["vendor", "vendor"], ["core", "core"]]);
  // The member defining `other` also needs intl, exactly as the linker extracts the whole member.
  const refs = (undefined_, defined = []) => ({ defined, undefined: undefined_ });
  assert.deepEqual([...linkShards(h, index, roots, refs(["other", "printf"]))], [["vendor", "vendor"], ["core", "core"], ["intl", "symbol icu_calendar"]]);
  // An unextracted member's references never select its shard.
  assert.deepEqual([...linkShards(h, index, roots, refs(["printf"])).keys()], ["vendor", "core"]);
  assert.deepEqual([...linkShards(h, index, roots, refs(["db_bridge"])).keys()], ["vendor", "core", "sqlite"]);
  // A reference the program defines itself never extracts the archive's member.
  assert.deepEqual([...linkShards(h, index, roots, refs(["other"], ["icu_calendar"])).keys()], ["vendor", "core"]);
  const missing = { ...h, exists: file => !file.endsWith("intl.symbols.bin") && h.exists(file) };
  assert.throws(() => linkShards(missing, { ...index, slots: new Map([...index.slots].map(([k, d]) => [k, { ...d, sha256: d.sha256 + "-x" }])) }, roots, refs([])),
    /LITH-TC-002.*symbol index.*intl[\s\S]*lith toolchain prepare/);
});

test("objectSymbols reads the definitions and strong references a static linker sees", async t => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const { objectSymbols } = await import("../src/driver/toolchain/archive.ts");
  const dir = mkdtempSync(join(tmpdir(), "object-symbols-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "a.c");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(source, "int ext(void); int weak_ref(void) __attribute__((weak)); int common_def;\n"
    + "static int local(void) { return 1; }\nint def(void) { return ext() + (weak_ref ? weak_ref() : 0) + local() + common_def; }\n");
  execFileSync(join(prefix, "bin/clang"), ["-c", "-O1", "-fcommon", source, "-o", join(dir, "a.o")]);
  const mangle = name => (process.platform === "darwin" ? "_" : "") + name;
  const symbols = objectSymbols(readFileSync(join(dir, "a.o")));
  assert.deepEqual(symbols.defined.sort(), [mangle("common_def"), mangle("def")].sort());
  assert.deepEqual(symbols.undefined, [mangle("ext")]);
});
