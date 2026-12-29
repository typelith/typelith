// LITH_BOOTSTRAP: what may be the previous generation, and the toolchain that stage 1 is built with.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { unpackMembers } from "../../packages/compiler/src/host/commands/source.ts";
import { encodeSymbolIndex } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { NAPI_TABLES } from "../../packages/compiler/src/driver/toolchain/cas/layers.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { NoPrevious, previousGeneration, RUNTIME_SOURCES, runtimeSources } from "../build/previous.mjs";
import { release, targetFiles } from "../build/release-oci.mjs";
import { tar } from "../build/tar.mjs";

const triple = rustTriple(process.platform, process.arch), EXE = process.platform === "win32" ? ".exe" : "";

function context(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "previous-"))), before = process.env.LITH_BOOTSTRAP;
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.LITH_BOOTSTRAP; else process.env.LITH_BOOTSTRAP = before;
  });
  const put = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  // A checkout with its prefix, and an older toolchain
  put("checkout/Cargo.toml", "new workspace");
  put("checkout/packages/llvm/index.ts", "new bindings");
  for (const name of ["bin/lith" + EXE, "bin/clang", "lib/libother.so", "lib/lith/std/a.ts"]) put("prefix/" + name, "new");
  for (const name of ["bin/lith" + EXE, "bin/lith-dispatch" + EXE, "bin/clang", "lib/lith/std/a.ts", "lib/lith/llvm/index.ts"]) put("old/" + name, "old");
  put("old/" + RUNTIME_SOURCES, tar([{ name: "crates/lith/src/lib.rs", data: Buffer.from("old runtime") }]));
  const read = path => readFileSync(path, "utf8");
  return { dir, put, read, find: () => previousGeneration(join(dir, "checkout"), join(dir, "prefix")) };
}

function checkComposed(read, { exe, home, runtime }) {
  assert.equal(read(exe), "old");
  assert.equal(read(join(home, "bin/lith" + EXE)), "old");
  assert.equal(read(join(home, "lib/lith/std/a.ts")), "old");
  // What links on this machine, and what is part of the sources that are compiled
  assert.equal(read(join(home, "bin/clang")), "new");
  assert.equal(read(join(home, "lib/lith/llvm/index.ts")), "new bindings");
  assert.equal(read(join(runtime, "crates/lith/src/lib.rs")), "old runtime");
}

test("without a usable LITH_BOOTSTRAP the message says what is wrong", async t => {
  const { dir, find } = context(t);
  const fails = message => assert.rejects(find, error => error instanceof NoPrevious && message.test(error.message));
  delete process.env.LITH_BOOTSTRAP;
  await fails(/LITH_BOOTSTRAP is not set.*self-hosting\.md/);
  process.env.LITH_BOOTSTRAP = join(dir, "nowhere");
  await fails(/nowhere does not exist/);
  process.env.LITH_BOOTSTRAP = join(dir, "prefix");
  await fails(/runtime\.tar/);
});

test("stage 1 gets the library and the runtime of the previous prefix, and the linker of this one", async t => {
  const { dir, read, find } = context(t);
  process.env.LITH_BOOTSTRAP = join(dir, "old");
  checkComposed(read, await find());
  checkComposed(read, await find());
});

test("an offline bundle is a previous generation, and is unpacked once", async t => {
  const { dir, put, read, find } = context(t);
  const digest = data => createHash("sha256").update(data).digest("hex"), base = "old/lib/lith/" + triple + "/";
  const symbols = encodeSymbolIndex([]), shards = {};
  const features = { vendor: [], core: ["ffi"], "core-hot": ["ffi", "hot"], "core-inspect": ["ffi", "hot", "inspect"], "dev-inspect": [] };
  for (const key of Object.keys(features)) {
    const paths = { path: `shards/${key}.a`, symbols: `shards/${key}.symbols.bin` };
    put(base + paths.path, key);
    put(base + paths.symbols, symbols);
    shards[key] = { ...paths, sha256: digest(key), size: key.length, symbolsSha256: digest(symbols), always: true, requires: [], provides: features[key].length ? ["lith:ffi"] : [] };
  }
  const flavors = { plain: { add: [], replace: {} }, hot: { add: [], replace: { core: "core-hot" } }, inspect: { add: ["dev-inspect"], replace: { core: "core-inspect" } } };
  put(base + "manifest.json", JSON.stringify({ schemaVersion: 1, lithVersion: "1.2.3", target: triple, abiSummaryFile: "abi-manifest.json", shards, flavors }));
  put(base + "abi-manifest.json", JSON.stringify(Object.entries(features).flatMap(([shard, names]) => names.map(name => ({ k: "feature", name, shard })))));
  put(base + "lithalloc.o", "allocator");
  put(base + "inspect-std/internal-system.d.ts", "declarations");
  for (const name of NAPI_TABLES) put(base + "exports/" + name, "table");
  const old = join(dir, "old"), host = ["bin/lith" + EXE, "bin/lith-dispatch" + EXE, "lib/lith/std/a.ts", RUNTIME_SOURCES]
    .map(path => ({ role: "host-lith", path, executable: !path.includes(".") }));
  release(join(dir, "oci"), "1.2.3", [{ prefix: old, target: triple, files: [...targetFiles(old, triple), ...host],
    platform: { os: process.platform === "win32" ? "windows" : process.platform, architecture: process.arch === "x64" ? "amd64" : process.arch } }]);
  const bundle = join(dir, "bundle.tar.zst");
  writeFileSync(bundle, zstdCompressSync(execFileSync("tar", ["--format=ustar", "-cf", "-", "index.json", "blobs"], { cwd: join(dir, "oci") })));
  process.env.LITH_BOOTSTRAP = bundle;
  const first = await find();
  checkComposed(read, first);
  const marker = join(dirname(first.exe), "marker");
  writeFileSync(marker, "");
  assert.deepEqual(await find(), first);
  assert.ok(statSync(marker));
  // Another bundle under the same name is read again
  utimesSync(bundle, 1, 1);
  assert.deepEqual(await find(), first);
});

test("the archive of the runtime sources has the crates without the checker, with long names, and the same bytes each time", t => {
  const { dir, put } = context(t);
  const long = "crates/" + "a-directory-with-a-long-name/".repeat(5) + "file.rs";
  put("checkout/" + long, "long");
  put("checkout/crates/lith-checker/src/lib.rs", "checker");
  put("checkout/crates/lith/target/x.o", "object");
  const root = join(dir, "checkout"), packed = runtimeSources(root, "crates/lith-checker");
  assert.deepEqual([...unpackMembers(packed).keys()].sort(), ["Cargo.toml", long].sort());
  assert.equal(Buffer.from(unpackMembers(packed).get(long).data).toString(), "long");
  assert.deepEqual(runtimeSources(root, "crates/lith-checker"), packed);
});
