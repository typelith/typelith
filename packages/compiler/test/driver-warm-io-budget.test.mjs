// Deterministic I/O and LLVM invocation ratchet for warm L6 object caching:
// - `compileUnitCached` on a warm L6 entry runs 0 `llvm.parse` calls, never asks for the (lazy) LLVM handle, and writes 0
//   `.ll` / `.o` files; on a miss it writes the `.ll` itself before running LLVM.
// - `compileDevObjects` on a warm L6 cache writes no `.ll` and exactly one `.o` per unit (the linker input, materialized
//   from the L6 entry), the parts of the program root included. The pooled path is checked on disk (Worker writes do not go through this host).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";
import { Tier0Store } from "../src/driver/cache/store.ts";
import { compileUnitCached } from "../src/driver/codegen/llvm-task.ts";
import { compileDevObjects } from "../src/driver/pipeline.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";
import { createNodeWorkerHost } from "../../host-node/src/driver-pool.mjs";
import { TaskPool } from "../src/driver/workers/scheduler.ts";
import { inlinePool } from "../src/driver/workers/worker-tasks.ts";

const OBJ_VER = "c".repeat(64);

function countingHost(base) {
  const counts = { llWrites: 0, objWrites: 0, otherWrites: 0, reads: 0 };
  const host = {
    ...base,
    readFile(path) {
      counts.reads++;
      return base.readFile(path);
    },
    writeFile(path, data) {
      if (path.endsWith(".ll")) counts.llWrites++;
      else if (path.endsWith(".o")) counts.objWrites++;
      else counts.otherWrites++;
      return base.writeFile(path, data);
    },
    reset() {
      counts.llWrites = 0;
      counts.objWrites = 0;
      counts.otherWrites = 0;
      counts.reads = 0;
    },
  };
  return { host, counts };
}

test("compileUnitCached performs zero LLVM parses and zero scratch disk writes on a warm L6 hit", () => {
  const libllvm = findLibLlvm();
  assert.ok(libllvm, "requires libLLVM");
  const dir = mkdtempSync(join(tmpdir(), "lith-warm-unit-"));
  const baseHost = createNodeDriverHost({});
  const store = new Tier0Store(baseHost, join(dir, "cache"), false);
  const realLlvm = openLlvm(libllvm);
  let parseCalls = 0;
  const proxyLlvm = new Proxy(realLlvm, {
    get(target, prop, receiver) {
      if (prop === "parse") return (...args) => { parseCalls++; return target.parse(...args); };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  try {
    const triple = realLlvm.hostTriple();
    mkdirSync(join(dir, "work"));
    const job = {
      unit: { name: "u0", llText: `target triple = "${triple}"\ndefine i32 @f() {\n  ret i32 7\n}\n` },
      spec: { triple, cpu: "generic", features: "", level: 0 },
      pipeline: "default<O0>",
      llPath: join(dir, "work", "u0.ll"),
      crashDir: undefined,
    };
    const { host, counts } = countingHost(baseHost);
    const cache = { store, objVersion: OBJ_VER };
    let llvmAsks = 0;
    const lazyLlvm = () => (llvmAsks++, proxyLlvm);

    const cold = compileUnitCached(host, cache, lazyLlvm, job);
    assert.ok(cold.byteLength > 0);
    assert.equal(parseCalls, 1);
    assert.equal(llvmAsks, 1);
    assert.equal(counts.llWrites, 1, "a miss writes its .ll before running LLVM (crash evidence)");
    assert.equal(readFileSync(job.llPath, "utf8"), job.unit.llText);
    assert.equal(store.stats.obj.misses, 1);

    parseCalls = 0;
    llvmAsks = 0;
    host.reset();
    const warm = compileUnitCached(host, cache, lazyLlvm, job);
    assert.deepEqual([...warm], [...cold]);
    assert.equal(parseCalls, 0, "warm L6 hit must never invoke llvm.parse");
    assert.equal(llvmAsks, 0, "warm L6 hit must never ask for the LLVM handle (no dlopen in a Worker that only hits)");
    assert.equal(counts.llWrites, 0, "warm L6 hit in compileUnitCached must write 0 .ll files");
    assert.equal(counts.objWrites, 0, "warm L6 hit in compileUnitCached must write 0 scratch .o files");
    assert.equal(store.stats.obj.hits, 1);
  } finally {
    realLlvm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileDevObjects warm L6 build invokes 0 LLVM module parses and pins scratch I/O ceiling", async () => {
  const libllvm = findLibLlvm();
  assert.ok(libllvm, "requires libLLVM");
  const dir = mkdtempSync(join(tmpdir(), "lith-warm-devobj-"));
  const baseHost = createNodeDriverHost({});
  const store = new Tier0Store(baseHost, join(dir, "cache"), false);
  const realLlvm = openLlvm(libllvm);
  let parseCalls = 0;
  const proxyLlvm = new Proxy(realLlvm, {
    get(target, prop, receiver) {
      if (prop === "parse") return (...args) => { parseCalls++; return target.parse(...args); };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  try {
    const fe = await compileSource("export const x = 40 + 2;\nconsole.log(x);\n", { stdClosure: true });
    const triple = realLlvm.hostTriple();
    const stubLib = join(dir, "stub.a");
    const stubAlloc = join(dir, "alloc.o");
    writeFileSync(stubLib, "");
    writeFileSync(stubAlloc, "");
    const tc = resolveToolchain(baseHost, triple, { liblith: stubLib, allocator: stubAlloc, linker: process.execPath });
    const manifest = {
      layoutHash: 1n,
      layoutSymbol: "lith_layout_v1",
      triple,
      cpu: tc.cpu,
      features: tc.features,
      abi: checkoutAbi,
      links: [],
      nativeFns: [],
      entriesRs: readFileSync(new URL("../../../crates/lith-abi/src/entries.rs", import.meta.url), "utf8"),
    };
    const objCache = { store, cacheDir: join(dir, "cache"), objVersion: OBJ_VER };
    const { host, counts } = countingHost(baseHost);

    const cold = await compileDevObjects({
      frontend: fe, host, llvm: proxyLlvm, toolchain: tc, manifest, workDir: join(dir, "w1"), objCache,
    });
    assert.ok(cold.units.length > 5);
    assert.equal(parseCalls, cold.units.length);

    parseCalls = 0;
    host.reset();
    const warm = await compileDevObjects({
      frontend: fe, host, llvm: proxyLlvm, toolchain: tc, manifest, workDir: join(dir, "w2"), objCache,
    });
    assert.equal(warm.objects.length, cold.objects.length);
    assert.ok(warm.units.some((u) => u.root) && warm.units.some((u) => !u.root), "must include the program root and modules");
    assert.equal(parseCalls, 0, "every unit, the program root too, must hit L6 with 0 LLVM parses");
    assert.equal(counts.llWrites, 0);
    assert.deepEqual(readdirSync(join(dir, "w2")).filter((f) => f.endsWith(".ll")), []);
    // One .o per unit: the linker input (the L6 entry carries a checksum header, so it cannot be linked in place).
    assert.equal(counts.objWrites, warm.units.length, `warm objWrites ${counts.objWrites}, expected one per unit (${warm.units.length})`);
    assert.equal(counts.otherWrites, 0, "a warm build writes nothing else through the host");
    // a work directory the user asked for (--work-dir, --emit obj) keeps every unit's .ll even on a warm build
    host.reset();
    const kept = await compileDevObjects({
      frontend: fe, host, llvm: proxyLlvm, toolchain: tc, manifest, workDir: join(dir, "w3"), objCache, keepLl: true,
    });
    assert.equal(counts.llWrites, kept.units.length);
    assert.deepEqual(readdirSync(join(dir, "w3")).filter((f) => f.endsWith(".ll")).sort(), kept.units.map((u) => `${u.name}.ll`).sort());
    for (const u of kept.units) {
      assert.equal(readFileSync(join(dir, "w3", `${u.name}.ll`), "utf8"), readFileSync(join(dir, "w1", `${u.name}.ll`), "utf8"));
    }
  } finally {
    realLlvm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pooled compileDevObjects: a warm build leaves no .ll, checks main-thread units before dispatch, and its objects are byte-identical", async () => {
  const libllvm = findLibLlvm();
  assert.ok(libllvm, "requires libLLVM");
  const dir = mkdtempSync(join(tmpdir(), "lith-warm-pool-"));
  const host = createNodeDriverHost({});
  const realLlvm = openLlvm(libllvm);
  const pool = TaskPool.open(createNodeWorkerHost(), { libllvm }, 2);
  let posted = 0;
  const run = pool.run.bind(pool);
  pool.run = (task, cost) => (posted++, run(task, cost));
  try {
    const fe = await compileSource("export const x = 40 + 2;\nconsole.log(x);\n", { stdClosure: true });
    const triple = realLlvm.hostTriple();
    const stubLib = join(dir, "stub.a");
    const stubAlloc = join(dir, "alloc.o");
    writeFileSync(stubLib, "");
    writeFileSync(stubAlloc, "");
    const tc = resolveToolchain(host, triple, { liblith: stubLib, allocator: stubAlloc, linker: process.execPath });
    const manifest = {
      layoutHash: 1n, layoutSymbol: "lith_layout_v1", triple, cpu: tc.cpu, features: tc.features, abi: checkoutAbi, links: [], nativeFns: [],
      entriesRs: readFileSync(new URL("../../../crates/lith-abi/src/entries.rs", import.meta.url), "utf8"),
    };
    const build = async (work) => {
      const store = new Tier0Store(host, join(dir, "cache"), false);
      posted = 0;
      const out = await compileDevObjects({ frontend: fe, host, llvm: realLlvm, toolchain: tc, manifest, workDir: join(dir, work), objCache: { store, cacheDir: join(dir, "cache"), objVersion: OBJ_VER }, pool });
      return { out, store, posted };
    };
    const cold = await build("w1");
    const warm = await build("w2");
    const names = (work) => readdirSync(join(dir, work)).filter((f) => f.endsWith(".ll")).sort();
    assert.equal(names("w1").length, cold.out.units.length, "a cold build writes every unit's .ll");
    assert.deepEqual(names("w2"), [], "a warm build writes no .ll");
    assert.equal(warm.store.stats.obj.misses, 0);
    assert.equal(warm.store.stats.obj.hits, warm.out.units.length, "every unit hits L6");
    // units emitted on the main thread (the support unit, the program root parts) are looked up in L6 before dispatch: on a
    // warm build every one is served without a task
    const moduleCount = fe.program.initOrder.filter((k) => fe.hirModules.has(k)).length;
    assert.equal(cold.store.stats.emit.misses, moduleCount);
    assert.equal(warm.store.stats.emit.hits, moduleCount);
    assert.equal(warm.store.stats.emit.misses, 0);
    assert.equal(warm.store.stats.emit.writes, 0);
    const mainUnits = [warm.out.units[0], ...warm.out.units.slice(1 + moduleCount)];
    const servedOnMain = mainUnits.length;
    assert.ok(servedOnMain > 1);
    assert.equal(cold.posted, warm.out.units.length, "a cold build dispatches one task per unit");
    assert.equal(warm.posted, cold.posted - servedOnMain, `warm posted ${warm.posted} tasks, cold ${cold.posted}`);
    assert.deepEqual(warm.out.objects.map((p) => readFileSync(p)), cold.out.objects.map((p) => readFileSync(p)), "warm objects are byte-identical to cold");
  } finally {
    await pool.close();
    realLlvm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startup tree-hash memo: a warm process reads 0 files, and a same-size edit with its mtime restored is still seen (ctime)", async () => {
  const { treeHash, treeMemoStats } = await import("../../host-node/src/cache-inputs.mjs");
  const dir = mkdtempSync(join(tmpdir(), "lith-tree-memo-"));
  const saved = process.env.LITH_CACHE_DIR;
  process.env.LITH_CACHE_DIR = join(dir, "cache");
  try {
    const tree = join(dir, "t");
    mkdirSync(join(tree, "sub"), { recursive: true });
    writeFileSync(join(tree, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(tree, "sub", "b.ts"), "export const b = 2;\n");
    const { statSync, utimesSync } = await import("node:fs");
    const file = join(tree, "a.ts");
    utimesSync(file, 1700000000, 1700000000); // a whole second: restorable exactly below
    const reads = () => treeMemoStats.fileReads;
    let r = reads();
    const racy = treeHash(tree, [tree]);
    assert.equal(reads() - r, 2, "files changed within the racy window are hashed, not memoized");
    r = reads();
    assert.equal(treeHash(tree, [tree]), racy);
    assert.equal(reads() - r, 2, "a racy tree is never memoized");
    await new Promise((res) => setTimeout(res, 2100));
    r = reads();
    assert.equal(treeHash(tree, [tree]), racy);
    assert.equal(reads() - r, 2, "first non-racy call computes and records");
    r = reads();
    assert.equal(treeHash(tree, [tree]), racy);
    assert.equal(reads() - r, 0, "in-process memo hit reads 0 files");
    // another process: the on-disk memo under the cache root
    const { execFileSync } = await import("node:child_process");
    const probe = `const m = await import(${JSON.stringify(new URL("../../host-node/src/cache-inputs.mjs", import.meta.url).href)});` +
      `const h = m.treeHash(${JSON.stringify(tree)}, [${JSON.stringify(tree)}]); console.log(JSON.stringify({ h, reads: m.treeMemoStats.fileReads }));`;
    const child = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probe], { env: process.env, encoding: "utf8" }).trim().split("\n").pop());
    assert.deepEqual(child, { h: racy, reads: 0 }, "a fresh process hits the on-disk memo and reads 0 files");
    // same size, mtime put back: ctime still moves, so the memo misses and the new content is hashed
    const before = statSync(file, { bigint: true });
    writeFileSync(file, "export const a = 9;\n");
    utimesSync(file, 1700000000, 1700000000);
    const after = statSync(file, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.size, before.size);
    r = reads();
    const edited = treeHash(tree, [tree]);
    assert.notEqual(edited, racy, "an edit with a restored mtime must change the hash");
    assert.equal(reads() - r, 2);
  } finally {
    if (saved === undefined) delete process.env.LITH_CACHE_DIR;
    else process.env.LITH_CACHE_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dev build with one job (inlinePool) does not emit an unchanged module again, and links what the serial path does", async () => {
  const libllvm = findLibLlvm();
  assert.ok(libllvm, "requires libLLVM");
  const dir = mkdtempSync(join(tmpdir(), "lith-inline-pool-"));
  const host = createNodeDriverHost({});
  const realLlvm = openLlvm(libllvm);
  try {
    const fe = await compileSource("export const x = 40 + 2;\nconsole.log(x);\n", { stdClosure: true });
    const triple = realLlvm.hostTriple();
    const stubLib = join(dir, "stub.a");
    const stubAlloc = join(dir, "alloc.o");
    writeFileSync(stubLib, "");
    writeFileSync(stubAlloc, "");
    const tc = resolveToolchain(host, triple, { liblith: stubLib, allocator: stubAlloc, linker: process.execPath });
    const manifest = {
      layoutHash: 1n, layoutSymbol: "lith_layout_v1", triple, cpu: tc.cpu, features: tc.features, abi: checkoutAbi, links: [], nativeFns: [],
      entriesRs: readFileSync(new URL("../../../crates/lith-abi/src/entries.rs", import.meta.url), "utf8"),
    };
    const build = async (work, pooled) => {
      const store = new Tier0Store(host, join(dir, "cache-" + pooled), false);
      const out = await compileDevObjects({ frontend: fe, host, llvm: realLlvm, toolchain: tc, manifest, workDir: join(dir, work),
        objCache: { store, cacheDir: join(dir, "cache-" + pooled), objVersion: OBJ_VER }, pool: pooled ? inlinePool(host, realLlvm) : undefined });
      return { objects: out.objects.map((p) => readFileSync(p)), store };
    };
    const serial = await build("w0", false);
    const cold = await build("w1", true);
    const warm = await build("w2", true);
    const moduleCount = fe.program.initOrder.filter((k) => fe.hirModules.has(k)).length;
    assert.deepEqual(cold.objects, serial.objects);
    assert.deepEqual(warm.objects, serial.objects);
    assert.equal(warm.store.stats.emit.hits, moduleCount);
    assert.equal(warm.store.stats.emit.misses, 0);
  } finally {
    realLlvm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
