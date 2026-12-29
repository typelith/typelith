// Every fixed-size heap allocation M5 emits checks its
// result before the first store, and a null result is terminal (lithrt_trap, then the cooperative-exit edge that
// never enters a JS handler), not a store through null and not a catchable RangeError. The allocations are
// EFF_ALLOC without EFF_THROWS in mir/ir/ops.ts; the certificate's Birth window relies on that.
import { checkoutRtBindings } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { caseBinary } from "./support/case-binary.mjs";
import { locateTools } from "./support/native-tools.mjs";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { REP_I64 } from "../src/mir/ir/ops.ts";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

const FAKE_LAYOUT = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };
const FIXED = /^\s*(%[\w.]+) = call ptr @"?(lithrt_gc_alloc|lithrt_slot_new|lithrt_array_new)"?\(/;

/** Every fixed-size allocation in `ll` with the two lines after it. */
function allocations(ll) {
  const lines = ll.split("\n");
  const out = [];
  lines.forEach((line, k) => {
    const m = FIXED.exec(line);
    if (m) out.push({ result: m[1], entry: m[2], line, next: lines[k + 1] ?? "", branch: lines[k + 2] ?? "" });
  });
  return out;
}

function assertChecked(ll, where) {
  const sites = allocations(ll);
  for (const s of sites) {
    const check = new RegExp(`^\\s*(%[\\w.]+) = icmp (?:eq|ne) ptr ${s.result.replace(/[.]/g, "\\.")}, null$`).exec(s.next);
    assert.ok(check, `${where}: ${s.entry} result ${s.result} is used before a null check:\n${s.line}\n${s.next}`);
    assert.match(s.branch, new RegExp(`br i1 ${check[1].replace(/[.]/g, "\\.")},`), `${where}: the null check of ${s.result} does not branch`);
  }
  return sites.length;
}

describe("fixed-size allocations are checked and terminal", () => {
  it("a boxed i64 traps on a null allocation instead of raising a catchable RangeError", () => {
    const cg = new CodeGen(new UnitBuilder("box64", checkoutRtBindings()));
    cg.startLabel("entry");
    cg.box("%x", REP_I64);
    const ir = cg.lines.join("\n");
    assert.equal(assertChecked(ir, "boxSlot"), 1);
    assert.match(ir, /call void @"?lithrt_trap"?\(ptr @"?lith_trap_oom"?, i1 false\)\n\s*br label %exc/);
    assert.doesNotMatch(ir, /lithrt_isolate_exception|rtraise|RangeError/, "no JS-visible failure path");
    assert.ok(cg.excTargets.has("exc"), "the terminal edge is the function's exception exit");
  });

  it("box.new, closure.make, obj.new, class.new and arr.new literals check their result in dev and release", async () => {
    const out = await compileSource(`
      class P { x = 1; }
      function counter(): () => number { let n = 0; return () => ++n; }
      function shape(a: number, o: P): { a: number; o: P } { return { a, o }; }
      function refs(o: P): P[] { return [o, o]; }
      function nums(a: number): number[] { return [a, a + 1]; }
      function text(pair: [number]): string { return "v" + pair[0]; }
      const c = counter(); c();
      console.log(text([12.5]));
      console.log(c(), shape(1, new P()).a, refs(new P()).length, nums(2)[1]);
    `, { stdClosure: true });
    for (const [name, lowering] of [["dev", lowerProgramDev], ["release", releaseLowering()]]) {
      const units = emitDevUnits(out, FAKE_LAYOUT, lowering);
      const user = units.find((u) => u.llText.includes('source_filename = "demo:main.ts"'));
      assert.ok(user, name);
      const support = units.find(u => u.name === "lith_support").llText;
      assert.match(support, /define hidden ptr [^\n]*lith_cg_to_string[^}]*call void @"?lithrt_trap"?[^\n]*\n\s*ret ptr null/);
      const seen = new Set(allocations(user.llText).map((s) => s.entry));
      if (name === "dev") {
        // On null, the caller checks for a pending terminal exception before raising a type mismatch.
        assert.match(user.llText, /call ptr @"?lith_cg_to_string"?[^\n]*\n[^\n]*icmp eq ptr [^\n]*\n[^\n]*br i1 [^\n]*\n[^\n]*:\n[^\n]*call i64 @"?lithrt_isolate_exception/);
        // The program exercises every fixed-size entry; release may scalar-replace some of them.
        for (const e of ["lithrt_gc_alloc", "lithrt_slot_new", "lithrt_array_new"]) assert.ok(seen.has(e), `${name}: no ${e} emitted`);
      }
      let n = 0;
      for (const u of units) n += assertChecked(u.llText, `${name} ${u.name}`);
      assert.ok(n > 0, name);
      assert.match(user.llText, /@"?lith_trap_oom"? = linkonce_odr hidden unnamed_addr constant \[14 x i8\] c"out of memory\\00"/);
    }
  });
});

// Each program allocates through one fixed-size entry in a loop and keeps everything alive, so the
// first GC page the preload refuses makes exactly that allocation return null.
const PROGRAMS = {
  "closure.make": `function main(): void { let head: () => unknown = () => 0; for (;;) { const p = head; head = () => p; } } export function run() { main(); }`,
  "box.new": `function cell(prev: unknown): () => unknown { let x = prev; return () => { x = x; return x; }; }
    function main(): void { let head: unknown = null; for (;;) head = cell(head); } export function run() { main(); }`,
  "obj.new": `function main(): void { let head: unknown = null; for (;;) head = { next: head }; } export function run() { main(); }`,
  "class.new": `class N { next: N | null = null; }
    function main(): void { let head: N | null = null; for (;;) { const n = new N(); n.next = head; head = n; } } export function run() { main(); }`,
  "arr.new": `function main(): void { let head: unknown = null; for (;;) head = [head, head]; } export function run() { main(); }`,
};

// The callback keeps every pointer it gets, so the BigInt of a parameter is what the refused page fails. Its RangeError reaches
// the caller of the C function like an exception of the callback's own, and the program goes on.
const FFI = { "ffi callback argument": `import { dlopen, FfiCallback } from "lith:ffi";
  const types = { arguments: ["pointer", "pointer"], return: "int32" } as const;
  export function run() {
    const c = dlopen("${process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6"}", { qsort: { arguments: ["buffer", "uint64", "uint64", { callback: types }], return: "void" } }).functions;
    const kept = new Array<bigint | null>(400000).fill(null);
    let n = 0;
    const cb = new FfiCallback(types, (a, _b) => { kept[n++] = a; return 0; });
    let failed: unknown;
    try { c.qsort(new Int32Array(200000), 200000n, 4n, cb); } catch (e) { failed = e; }
    kept.fill(null);
    console.log(n > 1000, String(failed));
    n = 0;
    c.qsort(new Int32Array(2), 2n, 4n, cb);
    console.log(n);
  }` };

describe("a refused GC page ends the program with the out-of-memory trap", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const tools = locateTools(root);
  const preload = process.platform === "darwin" ? "DYLD_INSERT_LIBRARIES" : process.platform === "linux" ? "LD_PRELOAD" : undefined;
  const missing = [...tools.missing, ...(preload ? [] : [`a preload mechanism on ${process.platform}`])];
  if (missing.length > 0) {
    it("NOT RUN: missing tools", (t) => { const msg = `NOT RUN: ${missing.join("; ")}`; console.log(msg); t.skip(msg); });
    return;
  }
  let work, shim;
  after(() => { if (work) rmSync(work, { recursive: true, force: true }); });
  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-alloc-oom-"));
    shim = join(work, process.platform === "darwin" ? "limit.dylib" : "limit.so");
    const cc = spawnSync(tools.clang, ["-shared", "-fPIC", "-O1", "-o", shim, join(import.meta.dirname, "fixtures/oom/gc-page-limit.c"), ...(process.platform === "linux" ? ["-ldl"] : [])], { encoding: "utf8" });
    assert.equal(cc.status, 0, cc.stderr);
  });
  for (const mode of ["--dev", "--release"]) {
    const binary = caseBinary(PROGRAMS, { args: [mode, "--jobs", "4"] });
    for (const op of Object.keys(PROGRAMS)) {
      it(`${op} ${mode}`, () => {
        const run = binary.spawn(op, { timeout: 120_000, env: { ...process.env, [preload]: shim, LITH_TEST_GC_PAGES: "48" } });
        assert.equal(run.signal, null, `${op} ${mode} died by ${run.signal}: ${run.stderr}`);
        assert.equal(run.status, 2, `${op} ${mode}: ${run.stderr}`);
        assert.match(run.stderr, /^lith: trap: out of memory$/m);
      });
    }
    const ffi = caseBinary(FFI, { args: [mode, "--jobs", "4"], lib: ["esnext", "lith.web", "lith", "lith.ffi"] });
    it(`ffi callback argument ${mode}`, () => {
      const run = ffi.spawn("ffi callback argument", { timeout: 120_000, env: { ...process.env, [preload]: shim, LITH_TEST_GC_PAGES: "48" } });
      assert.deepEqual([run.status, run.stdout], [0, "true RangeError: BigInt allocation failed\n1\n"], run.stderr);
    });
  }
});
