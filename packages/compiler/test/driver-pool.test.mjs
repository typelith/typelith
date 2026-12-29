// The driver's unified task pool:
//   1. TaskPool itself (fake Worker, no tools): results return by submission order, longest task first, on Worker crash the running and queued tasks end with errors;
//   2. one multi-module program (two user modules + std closure) compiled serially and with a pool of 4 Workers: every .ll, .o and the linked executable are byte-identical,
//      with tier0 L6 the statistics merged back equal the serial ones, and the output equals Node's;
//   2b. t2..t6 of the frontend run in the same pool (fe-pool.ts, environment via WorkerEnvWire): each module's HIR section is byte-identical to in-process serial,
//      and the executables of the pooled backend are identical too;
//   2c. one Worker handler compiling different units in turn: the later .o equals compiling it alone (each unit has its own TargetMachine);
//   3. when LLVM rejects a unit the .ll stays on disk (<cacheDir>/crash/ with a cache root) and the repro command in the error, copied as is, reproduces the same error through the CLI's --from ll.
// Parts 2 and 3 need a real checker, libLLVM 23, clang + lld and liblith.a (as e2e-dev.test.mjs); if any is missing they are skipped with "NOT RUN" naming it.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TaskPool, maxJobs } from "../src/driver/workers/scheduler.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { compileDevObjects, emitDevUnits, refreshDevObjects } from "../src/driver/pipeline.ts";
import { buildDev } from "./support/build-dev.mjs";
import { openObjCache, compileUnit, LlvmUnitError } from "../src/driver/codegen/llvm-task.ts";
import { createDriverTaskHandler } from "../src/driver/workers/worker-tasks.ts";
import { readLiblithManifest, resolveToolchain } from "../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { createNodeWorkerHost, processInitGate } from "../../host-node/src/driver-pool.mjs";
import { compileAllocator } from "../../host-node/src/allocator.mjs";
import { compileSource } from "./support/front-end.mjs";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { viewUint8 } from "../src/hir/ids.ts";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { locateTools } from "../../../tools/corpus/toolchain.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");

/** Fake Worker: on {id, ms, fail?} waits ms and answers {id, worker}; with fail the thread "dies". */
function fakeHost(log) {
  let n = 0;
  return {
    logicalCpus: 3,
    spawn() {
      const me = n++;
      let onMsg;
      let onErr;
      return {
        post(m) {
          log.push([me, m.id]);
          setTimeout(() => (m.fail ? onErr(new Error(`boom ${m.id}`)) : onMsg({ id: m.id, worker: me })), m.ms);
        },
        onMessage(h) { onMsg = h; },
        onError(h) { onErr = h; },
        async terminate() {},
      };
    },
  };
}

describe("TaskPool (fake Worker)", () => {
  it("results return by submission order, the costlier tasks are dispatched first", async () => {
    const log = [];
    const pool = TaskPool.open(fakeHost(log), { libllvm: "" }, 2);
    const costs = [1, 50, 3, 40, 2, 30];
    const out = await Promise.all(costs.map((c, id) => pool.run({ id, ms: c }, c)));
    assert.deepEqual(out.map((r) => r.id), [0, 1, 2, 3, 4, 5]);
    // dispatch starts after the synchronous submission: first the costliest 1 and 3, then 5, 2, 4, 0
    assert.deepEqual(log.map(([, id]) => id), [1, 3, 5, 2, 4, 0]);
    await pool.close();
  });

  it("Worker crash: its task in flight errors, the others are done by live Workers; if all die, queued ones error too", async () => {
    const pool = TaskPool.open(fakeHost([]), { libllvm: "" }, 2);
    const a = pool.run({ id: 0, ms: 5, fail: true }, 10);
    const b = pool.run({ id: 1, ms: 1 }, 5);
    const c = pool.run({ id: 2, ms: 1 }, 1);
    await assert.rejects(a, /driver worker exited abnormally: boom 0/);
    assert.equal((await b).id, 1);
    assert.equal((await c).id, 2);
    await pool.close();
    const solo = TaskPool.open(fakeHost([]), { libllvm: "" }, 1);
    const x = solo.run({ id: 0, ms: 1, fail: true }, 2);
    const y = solo.run({ id: 1, ms: 1 }, 1);
    await assert.rejects(x, /boom 0/);
    await assert.rejects(y, /all driver workers exited abnormally/);
    await solo.close();
  });

  it("Workers start on demand: one task starts one; only queued tasks beyond idle Workers grow the pool to the limit", async () => {
    const pool = TaskPool.open(fakeHost([]), { libllvm: "" }, 4);
    assert.equal(pool.size, 0);
    await pool.run({ id: 0, ms: 1 }, 1);
    assert.equal(pool.size, 1);
    await Promise.all([1, 2, 3, 4, 5, 6].map((id) => pool.run({ id, ms: 2 }, 1)));
    assert.equal(pool.size, 4);
    await pool.close();
  });

  it("LITH_MAX_JOBS: unset takes the logical core count, invalid values error", () => {
    assert.equal(maxJobs(() => undefined, 6), 6);
    assert.equal(maxJobs(() => "3", 6), 3);
    assert.throws(() => maxJobs(() => "0", 6), /positive integer/);
    assert.throws(() => maxJobs(() => "x", 6), /positive integer/);
  });
});

const tools = locateTools(LITH);

const MAIN = `import { Shape, Circle, Square, total } from "./shapes.js";
import { fmt } from "./fmt.js";
const xs: Shape[] = [];
for (let i = 1; i <= 6; i++) xs.push(i % 2 === 0 ? new Circle(i) : new Square(i));
const m = new Map<string, number>();
for (const s of xs) m.set(s.name(), (m.get(s.name()) ?? 0) + 1);
console.log(fmt(total(xs)), [...m.entries()].map(([k, v]) => k + "=" + v).join(","));
console.log(JSON.stringify({ n: xs.length, names: xs.map((s) => s.name()) }));
`;
const SHAPES = `export abstract class Shape { abstract area(): number; abstract name(): string; }
export class Circle extends Shape { r: number; constructor(r: number) { super(); this.r = r; } area(): number { return Math.PI * this.r * this.r; } name(): string { return "circle"; } }
export class Square extends Shape { s: number; constructor(s: number) { super(); this.s = s; } area(): number { return this.s * this.s; } name(): string { return "square"; } }
export function total(xs: readonly Shape[]): number { return xs.reduce((a, s) => a + s.area(), 0); }
`;
const FMT = `export function fmt(x: number): string { return x.toFixed(3).padStart(12, "."); }
`;

describe("unified task pool: serial and pooled outputs are byte-identical", () => {
  if (tools.missing.length > 0) {
    it("NOT RUN: missing tools", (t) => {
      const msg = `NOT RUN: ${tools.missing.join("; ")}`;
      console.log(msg);
      t.skip(msg);
    });
    return;
  }

  let work;
  let llvm;
  let pool;
  let manifest;
  let toolchain;
  let fe;
  const host = createNodeDriverHost();
  before(async () => {
    work = mkdtempSync(join(tmpdir(), "lith-drv-pool-"));
    llvm = openLlvm(tools.libllvm, processInitGate());
    manifest = readLiblithManifest(new Uint8Array(readFileSync(tools.liblith)));
    const allocator = join(work, "lithalloc.o");
    compileAllocator(tools.clang, tools.allocatorSource, allocator);
    toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });
    pool = TaskPool.open(createNodeWorkerHost(), { libllvm: tools.libllvm }, 4);
    fe = await compileSource(MAIN, ({ stdClosure: true }), { "shapes.ts": SHAPES, "fmt.ts": FMT });
  });
  after(async () => {
    await pool?.close();
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  const build = (name, extra) => buildDev({
    // the executables have the same name (macOS ad-hoc signature and LC_UUID include the output file name), each in its own directory
    frontend: fe, host, llvm, toolchain, manifest, workDir: join(work, name), output: join(work, name, "prog"), ...extra,
  });
  // Several cases compare with these two builds of the same program; each is made once.
  const tasks = [];
  const spy = { newBatchId: () => pool.newBatchId(), run: (t, cost) => { tasks.push(t); return pool.run(t, cost); } };
  let serialBuild, pooledBuild;
  const serialOnce = () => (serialBuild ??= build("serial", {}));
  const pooledOnce = () => (pooledBuild ??= build("pooled", { pool: spy }));

  it("the manifest is bound only at emission: shape type numbers referenced by native record projections are defined uniquely by the program root", () => {
    const units = emitDevUnits(fe, manifest);
    const system = units.find(u => u.name === sym.moduleUnit("lith:internal:system"));
    const key = sym.shapeKey(["data", "read", "error"]);
    const id = sym.tyid(key);
    assert.ok(system.symbols.shapes.some(shape => shape.key === key));
    assert.ok(system.symbols.referencedNumberSymbols.some(ref => ref.symbol === id));
    const definitions = units.filter(u => u.llText.includes(`@"${id}" = hidden global i32`));
    assert.deepEqual(definitions.map(u => u.name), ["prog_root"]);
  });

  it("every .ll / .o and the executable are byte-identical and the output equals Node's", async () => {
    const serial = await serialOnce();
    const pooled = await pooledOnce();
    assert.ok(serial.units.length > 5, `multiple modules (with std): ${serial.units.length} units`);
    assert.deepEqual(pooled.units.map((u) => u.name), serial.units.map((u) => u.name));
    for (let i = 0; i < serial.units.length; i++) {
      const name = serial.units[i].name;
      assert.ok(serial.units[i].llText === readFileSync(join(work, "pooled", name + ".ll"), "utf8"), `${name}.ll differs`);
      assert.deepEqual(pooled.units[i].symbols, serial.units[i].symbols, `${name} symbol table differs`);
      assert.ok(readFileSync(serial.objects[i]).equals(readFileSync(pooled.objects[i])), `${name}.o differs`);
    }
    assert.ok(readFileSync(serial.output).equals(readFileSync(pooled.output)), "executables differ");
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-drv-node-"));
    const dir = tmp.path;
    writeFileSync(join(dir, "main.ts"), MAIN);
    writeFileSync(join(dir, "shapes.ts"), SHAPES);
    writeFileSync(join(dir, "fmt.ts"), FMT);
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    const expected = spawnSync(process.execPath, ["--no-warnings", "--import", join(LITH, "packages/host-node/src/ts-loader.mjs"), join(dir, "main.ts")], { encoding: "utf8" });
    assert.equal(expected.status, 0, expected.stderr);
    const run = spawnSync(pooled.output, [], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, expected.stdout);
  });

  it("the build context carries the @lib table of std: the whole-program view a Worker restores is isomorphic to the main thread's", async () => {
    await pooledOnce();
    const mod = tasks.find((t) => t.kind === "module");
    assert.ok(mod !== undefined, "there is a module task");
    assert.ok(fe.std?.index.lib !== undefined && fe.std.index.lib.size > 0, "the frontend supplied the @lib table");
    assert.equal(mod.build.lib, fe.std.index.lib, "the module task's build context carries the same @lib table");
  });

  it("frontend in the pool: each module's HIR section is byte-identical to serial, the executable too", async () => {
    const pooledFe = await compileSource(MAIN, ({ stdClosure: true }), { "shapes.ts": SHAPES, "fmt.ts": FMT }, new DriverFrontendPool(pool));
    assert.deepEqual([...pooledFe.hirModules.keys()], [...fe.hirModules.keys()]);
    for (const [k, seg] of fe.hirModules) {
      const a = viewUint8(seg.backing());
      const b = viewUint8(pooledFe.hirModules.get(k).backing());
      assert.ok(Buffer.from(a).equals(Buffer.from(b)), `${k} : HIR differs`);
    }
    const serial = await serialOnce();
    const pooled = await buildDev({
      frontend: pooledFe, host, llvm, toolchain, manifest, workDir: join(work, "fe-pooled"), output: join(work, "fe-pooled", "prog"), pool,
    });
    assert.ok(readFileSync(serial.output).equals(readFileSync(pooled.output)), "executables differ");
  });

  it("with tier0 L6: statistics merged by the pool equal serial ones (cold: all miss; warm: all hit), .o identical", async () => {
    const objVersion = "0".repeat(64);
    const stats = async (name, extra) => {
      const cacheDir = join(work, `cache-${name}`);
      const first = openObjCache(host, cacheDir, objVersion);
      const a = await build(`${name}-cold`, { objCache: first, ...extra });
      const second = openObjCache(host, cacheDir, objVersion);
      await build(`${name}-warm`, { objCache: second, ...extra });
      return { cold: first.store.stats.obj, warm: second.store.stats.obj, objects: a.objects, units: a.units.length };
    };
    const s = await stats("serial", {});
    const p = await stats("pooled", { pool });
    assert.equal(s.cold.misses, s.units);
    assert.equal(s.cold.writes, s.units);
    assert.equal(s.warm.hits, s.units);
    for (const t of ["cold", "warm"]) {
      const { bytesRead, bytesWritten, ...a } = s[t];
      const { bytesRead: br, bytesWritten: bw, ...b } = p[t];
      assert.deepEqual(b, a, t);
      assert.equal(bw, bytesWritten, t);
      assert.equal(br, bytesRead, t);
    }
    for (let i = 0; i < s.objects.length; i++) assert.ok(readFileSync(s.objects[i]).equals(readFileSync(p.objects[i])));
  });

  it("O1 and O2 of the same .ll each write cold and read warm from L6", async () => {
    const cacheDir = join(work, "cache-level");
    for (const [i, llvmLevel] of [1, 2, 1, 2].entries()) {
      const objCache = openObjCache(host, cacheDir, "0".repeat(64));
      const { units } = await build(`level-${i}`, { objCache, llvmLevel, pool });
      const cached = units.length;
      assert.equal(objCache.store.stats.obj.hits, i < 2 ? 0 : cached);
      assert.equal(objCache.store.stats.obj.misses, i < 2 ? cached : 0);
    }
  });

  it("a unit LLVM rejects: the .ll stays in <cacheDir>/crash/ and the repro command through --from ll gives the same error", async () => {
    const spec = { triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 1 };
    const cacheDir = join(work, "crash-cache");
    const unit = { name: "broken", llText: "define i32 @f() {\n  ret i64 0\n}\n" };
    const llPath = join(work, "broken.ll");
    writeFileSync(llPath, unit.llText);
    let err;
    try {
      compileUnit(host, llvm, { unit, spec, pipeline: "default<O1>", llPath, crashDir: join(cacheDir, "crash") });
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof LlvmUnitError, String(err));
    assert.match(err.keptLl.replace(join(cacheDir, "crash"), ""), /^.broken-[0-9a-f]{16}\.ll$/, "a unit of the same name with other text does not take its place");
    assert.equal(readFileSync(err.keptLl, "utf8"), unit.llText);
    // --features is the toolchain's feature string (non-empty on linux-arm64: +v8.2a,…); quoted whether empty or not
    const features = toolchain.features;
    assert.match(err.reproduce, new RegExp(`^lith build --from ll \\S+broken-\\w+\\.ll -o \\S+broken-\\w+\\.ll\\.o --target \\S+ --cpu \\S+ --features '${features.replace(/[+.*?^${}()|[\]\\]/g, "\\$&")}' --llvm-pipeline 'default<O1>' --codegen-level 1$`));
    // run the repro command as is ("lith" is that of this checkout)
    const argv = err.reproduce.match(/'[^']*'|\S+/g).slice(1).map((a) => (a.startsWith("'") ? a.slice(1, -1) : a));
    const r = spawnSync(nativeLith(), argv, { encoding: "utf8", env: { ...process.env, LITH_LIBLLVM: tools.libllvm } });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /broken-\w+\.ll parse failed/);
  });

  it("one Worker handler compiles a unit with @llvm.used and then others: the latter's .o equals compiling it alone (a TargetMachine is not reused across units)", () => {
    // ELF's TargetLoweringObjectFile records the @llvm.used global object pointers in a set it never clears; reusing a TargetMachine leaves them dangling after the previous module is freed,
    // and a global of the next module allocated at the same address goes into a separate section with retain: the .o depends on memory allocation (on Linux round 0 already differs with reuse).
    const N = 400;
    const consts = (p) => Array.from({ length: N }, (_, i) => `@${p}${i} = private unnamed_addr constant [8 x i8] c"abcdefg\\00", align 8`).join("\n");
    const used = { name: "used", llText: `${consts("a")}\n@llvm.used = appending global [${N} x ptr] [${Array.from({ length: N }, (_, i) => `ptr @a${i}`).join(", ")}], section "llvm.metadata"\n` };
    const plain = { name: "plain", llText: `${consts("b")}\ndeclare void @sink(ptr)\ndefine void @f() {\n${Array.from({ length: N }, (_, i) => `  call void @sink(ptr @b${i})`).join("\n")}\n  ret void\n}\n` };
    const dir = join(work, "tm-reuse");
    mkdirSync(dir, { recursive: true });
    const spec = { triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 1 };
    const handler = () => createDriverTaskHandler({ host, openLlvm: () => openLlvm(tools.libllvm, processInitGate()) });
    const compile = (h, unit, tag) => {
      const objPath = join(dir, `${unit.name}-${tag}.o`);
      const r = h.handle({ kind: "llvm", unit, llPath: join(dir, `${unit.name}-${tag}.ll`), objPath, spec, pipeline: "default<O1>", cache: undefined, crashDir: undefined });
      assert.ok(r.ok, r.message);
      return readFileSync(objPath);
    };
    const fresh = handler();
    let reference;
    try {
      reference = compile(fresh, plain, "fresh");
    } finally {
      fresh.dispose();
    }
    const reused = handler();
    try {
      for (let round = 0; round < 20; round++) {
        compile(reused, used, `r${round}`);
        assert.ok(compile(reused, plain, `r${round}`).equals(reference), `round ${round}: after compiling a unit with @llvm.used, plain.o differs from compiling it alone`);
      }
    } finally {
      reused.dispose();
    }
  });

  it("a task that is refused does not end the build while others still write (IC-06)", async () => {
    // Refuses the task `refuse` names and takes a while over every other one
    const failing = refuse => {
      const p = { running: 0, get capacity() { return pool.capacity; }, newBatchId: () => pool.newBatchId(), async run(req, cost) {
        if (refuse(req)) throw new Error("refused");
        p.running++;
        try { return await pool.run(req, cost); }
        finally { await new Promise(resolve => setTimeout(resolve, 300)); p.running--; }
      } };
      return p;
    };
    const modules = fe.program.initOrder.filter(k => fe.hirModules.has(k));
    const once = kind => { let n = 0; return req => req.kind === kind && n++ === 0; };
    // The support unit goes first, then the modules; the roots follow when all of those are done
    const seen = [];
    await compileDevObjects({ frontend: fe, host, toolchain, manifest, workDir: join(work, "refused-order"), pool: failing(req => { if (req.kind === "llvm") seen.push(req.unit.name); return false; }) });
    const last = req => req.kind === "llvm" && req.unit.name === seen.at(-1);
    for (const [name, compile, refuse] of [["module", compileDevObjects, once("module")], ["support", compileDevObjects, once("llvm")], ["root", compileDevObjects, last],
      ["refresh", refreshDevObjects, once("module")]]) {
      const slow = failing(refuse);
      await assert.rejects(compile({ frontend: fe, host, toolchain, manifest, workDir: join(work, "refused-" + name), pool: slow }, new Set(modules)), /refused/, name);
      assert.equal(slow.running, 0, name);
    }
  });

  it("compileDevObjects only goes to .o (pooled)", async () => {
    const r = await compileDevObjects({ frontend: fe, host, toolchain, manifest, workDir: join(work, "objs-only"), pool });
    assert.equal(r.objects.length, r.units.length);
    for (const o of r.objects) assert.ok(existsSync(o));
  });
});
