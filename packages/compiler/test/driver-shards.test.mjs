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
import { hotSymbols } from "./support/hot-symbols.mjs";

const root = resolve(import.meta.dirname, "../../..");
const triple = rustTriple(process.platform, process.arch);
const prefix = join(root, "out/toolchain", triple);
const dbCombinations = [
  [], ["sqlite"], ["postgres"], ["mysql"],
  ["sqlite", "postgres"], ["sqlite", "mysql"], ["postgres", "mysql"], ["sqlite", "postgres", "mysql"],
];
const host = () => createNodeCliHost({ ...process.env, LITH_HOME: prefix });
/** Makes `h` say why each shard is linked, and returns what it wrote to stderr: the message of a failed comparison. */
function shardReasons(h) {
  let said = "";
  const { env } = h;
  h.env = name => name === "LITH_BUILD_STATS" ? "1" : env(name);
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

test("installed plain and inspect DB closures are disjoint by slot, missing shards fail offline", () => {
  const h = host();
  for (const flavor of ["plain", "inspect"]) {
    const index = installedIndex(h, {}, flavor);
    const inspect = flavor === "inspect";
    assert.ok(index.rows.some(r => r.k === "feature" && r.name === "hot"));
    for (const db of dbCombinations) {
      const needs = new Set(db.map(d => "lith:native:db_" + d));
      const selected = selectShards(index, needs);
      const expected = ["vendor", "core", ...db, ...(inspect ? ["dev-inspect"] : [])];
      assert.deepEqual([...selected.keys()], expected);
      const files = shardFiles(h, index, selected);
      assert.equal(files.length, expected.length);
      assert.equal(files[0], join(index.dir, "shards", flavor === "plain" ? "core.a" : "core-inspect.a"));
      for (const file of files) {
        const absent = { ...h, exists: path => path !== file };
        assert.throws(() => shardFiles(absent, index, selected), /LITH-TC-002.*\n.*\n.*lith toolchain prepare/);
      }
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

test("Linux Lapis only selects the AV archive and shared library for media imports", t => {
  if (process.platform !== "linux") return t.skip("requires Linux: only that prefix has these shards");
  for (const flavor of ["plain", "inspect"]) {
    const index = installedIndex(host(), {}, flavor);
    for (const media of [false, true]) {
      const needs = new Set(["lith:native:lapis"]);
      if (media) needs.add("lith:native:av");
      const selected = selectShards(index, needs);
      assert.equal(selected.has("lapis-linux"), true);
      assert.equal(selected.has("av"), media);
      const rows = index.rows.filter(row => selected.has(index.keys.get(row.shard)));
      const files = runtimeLibraries({ ...host(), exists: () => true }, {}, triple, linkRows(rows), "/app/main");
      assert.equal(files.some(f => f.to === "/app/liblapis_av.so"), media);
    }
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

test("real DB imports select exactly the requested providers at the link boundary", async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "db-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(root, "packages/db");
  const project = join(dir, "tsconfig.json");
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "db-shards", type: "module", dependencies: { "@typelith/db": "file:" + db },
  }));
  const paths = {};
  for (const name of ["postgres", "mysql", "sqlite"])
    paths["@typelith/db/" + name] = [join(db, "src", name === "sqlite" ? "sqlite/native.ts" : name + ".ts")];
  writeFileSync(project, JSON.stringify({ extends: join(root, "examples/tsconfig.base.json"),
    compilerOptions: { paths }, files: ["main.ts"] }));
  for (const names of dbCombinations) {
    const lines = names.map(name => name === "sqlite"
      ? 'import { nativeSqliteDriver } from "@typelith/db/sqlite"; console.log(!!nativeSqliteDriver(":memory:"));'
      : `import { backend as ${name} } from "@typelith/db/${name}"; console.log(!!${name}("${name}://localhost/test", 1));`);
    writeFileSync(join(dir, "main.ts"), [...lines, 'console.log("ok");'].join("\n"));
    const h = host();
    const archives = [];
    const read = h.readFile;
    h.readFile = path => {
      if (path.endsWith(".a")) archives.push(path);
      return read(path);
    };
    const run = h.runTool;
    const linked = [];
    h.runTool = (cmd, args) => {
      linked.push(...args.filter(a => a.endsWith(".a")).map(a => a.split("/").at(-1)));
      return run(cmd, args);
    };
    const why = shardReasons(h);
    const release = names.length === 3;
    const index = installedIndex(h, {}, "plain");
    if (names.length === 1 && names[0] === "postgres") {
      let error = "";
      const offline = host();
      const exists = offline.exists;
      offline.exists = file => file !== join(index.dir, index.slots.get("postgres").path) && exists(file);
      offline.stderr = text => { error += text; };
      assert.equal(await runCli(offline, ["build", "--project", project, "--jobs", "2", "-o", join(dir, "missing")]), 1);
      assert.match(error, /LITH-TC-002.*postgres.*\n.*lith:native:db_postgres.*postgres.ts:1:1.*\n.*lith toolchain prepare/);
    }
    const args = ["build", "--project", project, "--jobs", "2", "-o", join(dir, "app")];
    if (release) args.push("--release");
    assert.equal(await runCli(h, args), 0, names.join(","));
    assert.deepEqual(archives, release ? [join(prefix, "lib/lith", triple, "shards/core.a")] : []);
    assert.ok(!linked.includes(index.slots.get("intl").path.split("/").at(-1)));
    assert.deepEqual(linked.sort(), ["core", "vendor", ...names].map(n => index.slots.get(n).path.split("/").at(-1)).sort(), why());
  }
});

test("only a reachable QUIC client or listener links the HTTP/3 shard", async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "http-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(join(dir, "package.json"), '{"name":"http-shards","type":"module"}');
  writeFileSync(project, JSON.stringify({ extends: join(root, "examples/tsconfig.base.json"), files: ["main.ts"] }));
  for (const [name, release, quic, source] of [
    ["local", true, false, readFileSync(join(root, "packages/http/test/size/h2.ts"), "utf8")],
    ["stdio", false, false, 'import { generateIdentity, serve, stdio } from "@typelith/http"; const id = generateIdentity(); serve(await stdio(), () => new Response(id.fingerprint));'],
    ["dial", false, true, 'import { connect, quic } from "@typelith/http"; console.log((await connect(quic({ host: "localhost", port: 443, fingerprint: null }))).protocol);'],
    ["listen", true, true, 'import { generateIdentity, listenQuic, serve } from "@typelith/http"; serve(await listenQuic({ identity: generateIdentity(), clients: "any" }), () => new Response("ok"));'],
  ]) {
    writeFileSync(join(dir, "main.ts"), source);
    const h = host();
    const index = installedIndex(h, {}, "plain");
    const exe = join(dir, name);
    const trace = release && process.platform === "linux" ? exe + ".members" : undefined;
    const run = h.runTool, linked = [];
    h.runTool = (cmd, args) => {
      if (!args.includes(exe)) return run(cmd, args);
      linked.push(...args);
      return run(cmd, trace ? [...args, "-Wl,--why-extract=" + trace] : args);
    };
    assert.equal(await runCli(h, ["build", "--project", project, "--jobs", "2", "-o", exe, ...(release ? ["--release"] : [])]), 0, name);
    const includes = slot => linked.includes(h.join(index.dir, index.slots.get(slot).path));
    assert.ok(includes("http23"), name);
    assert.equal(includes("http23-h3"), quic, name);
    if (trace) {
      const members = readFileSync(trace, "utf8");
      assert.match(members, /http23\.a\(/);
      assert.equal(members.includes("http23-h3.a("), quic, name);
      if (!quic) assert.doesNotMatch(members, /\b(?:quinn|quinn_proto|h3)::/);
    }
    if (release) {
      // The license list follows extracted archive members, including crates shared with other providers in vendor.
      const crates = new Set(parseLicenses(readFileSync(exe + ".licenses.txt", "utf8")).map(c => c.name));
      // rustls is not QUIC: the HTTP client and server of the core shard speak TLS with it
      for (const dep of ["quinn", "h3"]) assert.equal(crates.has(dep), quic, name + ": " + dep);
    }
  }
});

test("Temporal and Intl still pull the intl provider from system bindings", async t => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "intl-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["temporal-t262-zones", "dev-intl-number-data"]) {
    const h = host();
    const run = h.runTool;
    const linked = [];
    h.runTool = (cmd, args) => { linked.push(...args); return run(cmd, args); };
    const index = installedIndex(h, {}, "plain");
    assert.equal(await runCli(h, ["build", join(root, "tests/trace/own", name + ".ts"), "--jobs", "2", "-o", join(dir, name)]), 0);
    assert.ok(linked.includes(join(index.dir, index.slots.get("intl").path)), name);
  }
});

test("release keeps program debug info without extracting the development transport", async t => {
  await checkPlainRelease(t, "awfy/bounce", "Bounce true 1331\n");
});

test("release Base64 bindings do not extract HTTP, TLS or crypto providers", async t => {
  const fixture = "own/uint8-base64";
  await checkPlainRelease(t, fixture, readFileSync(join(root, "tests/trace", fixture + ".expected"), "utf8"));
});

test("release digests do not extract HTTP or TLS", async t => {
  const fixture = "own/lith-crypto-digest";
  await checkPlainRelease(t, fixture, readFileSync(join(root, "tests/trace", fixture + ".expected"), "utf8"), true);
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

// A custom archive is the whole runtime with every crate of one Cargo build in it: a build without the inspector says so
// in no manifest row, and is refused where the inspector is wanted, as an inspected one is everywhere else.
test("a custom archive built without the inspector is refused for inspection, and one with it for anything else", async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { ar, elf, enc } = await import("./support/archive-builder.mjs");
  const dir = mkdtempSync(join(tmpdir(), "custom-inspect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "main.ts");
  writeFileSync(entry, "console.log(1);\n");
  const archive = (name, ...features) => {
    const rows = [{ k: "runtime", triple, layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] }, abi: checkoutAbi },
      ...["hot", ...features].map(feature => ({ k: "feature", name: feature }))];
    const file = join(dir, name);
    writeFileSync(file, ar([{ name: "rt.o", data: elf([{ name: ".lith_manifest", data: enc(rows.map(row => JSON.stringify(row)).join("\n") + "\n") }]) }]));
    return file;
  };
  const refused = async args => {
    const h = host();
    let error = "";
    h.stderr = text => { error += text; };
    assert.equal(await runCli(h, args), 1, args.join(" "));
    assert.match(error, /incompatible inspect archive/);
  };
  await refused(["dev", entry, "--inspect", "--lib", archive("plain.a")]);
  await refused(["build", entry, "--release", "--lib", archive("inspected.a", "inspect"), "-o", join(dir, "app")]);
});

async function checkPlainRelease(t, fixture, expected, crypto = false) {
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
    assert.deepEqual(shards.sort(), ["core.a", "vendor.a"], why());
    return run(cmd, process.platform === "linux" ? [...args, "-Wl,--why-extract=" + trace] : args);
  };
  assert.equal(await runCli(h, ["build", join(root, "tests/trace", fixture + ".ts"), "--release",
    "--jobs", "2", "--no-cache", "-o", exe]), 0, why());
  assert.ok(linked, "no link command was seen");
  assert.equal(execFileSync(exe, { encoding: "utf8" }), expected);
  if (process.platform === "linux") {
    const members = readFileSync(trace, "utf8");
    assert.deepEqual(hotSymbols(execFileSync("nm", ["-C", exe], { encoding: "utf8", maxBuffer: 64 << 20 })), []);
    assert.match(members, /core\.a\(/);
    assert.doesNotMatch(members, /lith_dev_transport|lith_hot|lith_core_napi|LITH_NAPI_SYM_ANCHOR/);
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
