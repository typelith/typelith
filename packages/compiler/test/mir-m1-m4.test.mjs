// Text snapshot unit tests of m1-lower-hir and each dev m3 / m4 pass.
// The input is HIR from the real checker front end.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { InMemoryFrontendCacheStore } from "../src/fe/index.ts";
import { lowerModuleMir1, instantiateModuleDev, lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { lowerModuleHirToMir1 } from "../src/mir/lowering/m1-lower-hir.ts";
import { instantiateDefault } from "../src/mir/optimization/m3-instantiate.ts";
import { lowerOpenPoly } from "../src/mir/legalization/m4-lower-open-poly.ts";
import { legalizeRep } from "../src/mir/legalization/m4-legalize-rep.ts";
import { insertDrc } from "../src/mir/legalization/m4-insert-drc.ts";
import { MTY_INT, MTY_NUMBER, OP_CONST_I32, OP_CONST_UNDEF, OP_LOCAL_SET, OP_CONVERT_WIDEN, OP_ELEM_GET, packWord0, OP_CONVERT_CHECK, OP_CORO_LOAD, OP_CORO_LOAD_MODE, OP_CORO_LOAD_VALUE, OP_CORO_SAVE, OP_LOCAL_GET, VK_INST } from "../src/mir/ir/ops.ts";
import { printFunc, printModule } from "../src/mir/ir/print.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { isArrayLike } from "../src/mir/ir/type-class.ts";
import { HK_CLOSURE, HK_LET, HK_LIT_UNDEF, HK_LOCAL_SET } from "../src/hir/schema.ts";
import { readHeadSliceAt } from "../src/hir/tree/ops.ts";
import { TypeTable, TUP_REQ } from "../src/hir/types/types.ts";
import { STAGE_GENERIC, STAGE_OPT, verifyFunc, verifyModule } from "../src/mir/verification/verify.ts";
import { FIXTURES, compileSource } from "./support/front-end.mjs";

const DEV_DIR = join(FIXTURES, "..", "dev");
const DEV_FIXTURES = readdirSync(DEV_DIR).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)).sort();
const fixture = (name) => readFileSync(join(FIXTURES, `${name}.ts`), "utf8");
const only = (out) => [...out.hirModules.values()][0];
const funcText = (mod, insts, defSuffix) => {
  const inst = insts.find((i) => i.defKey.endsWith(defSuffix));
  assert.ok(inst, `no instance ${defSuffix}`);
  return printFunc(mod, inst.func);
};

describe("m1-lower-hir / m3-instantiate / m4-* (HIR of the real checker)", () => {
  it("checks each indexed bigint update once before arithmetic", async () => {
    const out = await compileSource(`
      export function update(a: bigint[], key: () => number) {
        const old = a[key()]!++;
        a[key()]! -= 2n;
        return old;
      }`);
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const text = printFunc(mod, mod.funcs.find(f => mod.def(f.defIdx).endsWith("#update")));
    for (const op of ["call.closure", "elem.get", "convert.check", "elem.set"]) {
      assert.equal(text.split(op).length - 1, 2, text);
    }
  });

  // simulate T6 missing a box or passing a wrong initial value, keeping the non-null type the consumer sees.
  for (const [site, source, kind] of [
    ["declaration", "const x = 'ok'; return () => x;", HK_LET],
    ["frame", "let x: number = 1; try { x = 2; } catch { return x; } return x;", HK_LOCAL_SET],
    ["capture", "const x = 'ok'; return () => x;", HK_CLOSURE],
  ]) {
    it("rejects undefined at " + site, async () => {
      // the counterexample rewrites nodes and must not pollute the section cache shared by compileSource.
      const out = await compileSource("export function f() { " + source + " }", { cache: new InMemoryFrontendCacheStore() });
      const seg = only(out), view = programViewOf(out.program);
      const lower = () => lowerModuleMir1(seg, view);
      lower();
      const n = Array.from({ length: seg.nodeCount }, (_, i) => i).find(i => seg.kindOf(i) === kind);
      assert.ok(n);
      if (kind === HK_LET) seg.nodes[n * 4 + 2] = 0;
      else {
        const value = kind === HK_CLOSURE ? readHeadSliceAt(seg, n, 0) : seg.slotA(n);
        assert.ok(value);
        seg.nodes[value * 4] = HK_LIT_UNDEF;
      }
      assert.throws(lower, new RegExp("ICE .*undefined.*" + site + "$"));
    });
  }

  it("initializes the wide EH slot before a potentially throwing assignment", async () => {
    const out = await compileSource(`
      export function f(next: () => number): number {
        let x: number;
        try { x = next(); } catch { return -1; }
        return x;
      }`);
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const { body } = mod.funcs.find(f => mod.def(f.defIdx).endsWith("#f"));
    const stores = body.blockOrder().flatMap(b => body.instsOf(b)).filter(i => body.op(i) === OP_LOCAL_SET);
    assert.equal(stores.length, 2);
    assert.equal(body.a(stores[0]), body.a(stores[1]));
    assert.equal(body.op(body.valueDef(body.b(stores[0]))), OP_CONST_UNDEF);
  });

  it("allows SSA assignment before first read and optional captures", async () => {
    const out = await compileSource("export function f(x: string | undefined) { let y: string; y = 'ok'; return [y, () => x]; }");
    lowerModuleMir1(only(out), programViewOf(out.program));
  });

  for (const [expr, op] of [["nums[0]", "elem.get"], ["box.n", "prop.get"], ["cb()", "call.closure"], ["box.read()", "send"], ["seed + 1", "num.binop"]]) {
    // A required first element gives the write type number while keeping the
    // actual elem.get and the implicit flow check at the shared slot read.
    it(`EH slot written by ${op} in try keeps exactly the required flow check`, async () => {
      const out = await compileSource(`
        class Box { n = 1; read() { return this.n; } }
        export function read(nums: [number, ...number[]], seed: number, box: Box, cb: () => number): number | undefined {
          let p: number | undefined = seed + 0;
          try { p = ${expr}; return p; }
          catch { return p; }
        }`);
      const mod = lowerModuleMir1(only(out), programViewOf(out.program));
      const fn = mod.funcs.find(f => mod.def(f.defIdx).endsWith("#read"));
      const text = printFunc(mod, fn);
      const { body } = fn;
      const insts = body.blockOrder().filter(b => body.unwindBlock(b) >= 0).flatMap(b => body.instsOf(b));
      assert.ok(text.includes(op), text);
      const reads = insts.filter(i => body.op(i) === OP_LOCAL_GET);
      assert.equal(reads.length, 1, text);
      const checks = insts.filter(i => body.op(i) === OP_CONVERT_CHECK && body.a(i) === body.result(reads[0]));
      assert.equal(checks.length, op === "num.binop" ? 0 : 1, text);
      if (op === "elem.get") {
        const view = programViewOf(out.program);
        const inst = instantiateDefault(view, mod, fn);
        lowerOpenPoly(view, inst);
        assert.match(printFunc(mod, inst.func), /arr\.get[^]*local\.get[^]*convert\.check/);
      }
    });
  }

  it("m1: straight-line arithmetic becomes one block, HIR types are kept as they are (LocalTypeId), console.log is read before the arguments and keeps the receiver", async () => {
    const out = await compileSource(fixture("arith"));
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    assert.equal(printModule(mod), `module "demo:main.ts"
fn @"demo:main.ts#area"(v0: t1, v1: t1) -> t1 {
b0:
  v2: t1 = num.binop * v0, v1
  v3: t1 = num.binop - v0, v1
  v4: t3 = const.num 2
  v5: t1 = num.binop / v3, v4
  v6: t1 = num.binop + v2, v5
  v7: t4 = const.num 3
  v8: t1 = num.binop % v0, v7
  v9: t1 = num.binop - v6, v8
  return v9
}
init @"demo:main.ts#<init>"() -> void {
b0:
  v0: t9 = global.get @"std:lib/lith.web.d.ts#console" !static
  v1: t5 = prop.get v0, "log"
  v2: t4 = const.num 3
  v3: t10 = const.num 4
  v4: t1 = call @"demo:main.ts#area", v2, v3
  v5: t7 = call.closure v1, v0, v4
  return
}
`);
  });

  it("m1: parameters and locals rewritten in a while loop become loop header block parameters; two lowerings print the same", async () => {
    const out = await compileSource(fixture("control"));
    const a = printModule(lowerModuleHirToMir1(only(out), programViewOf(out.program)));
    const b = printModule(lowerModuleHirToMir1(only(out), programViewOf(out.program)));
    assert.equal(a, b);
    assert.match(a, /jump b1\(v0, v1\)\nb1\(v2: t1, v16: t1\):/);
    assert.match(a, /v18: t1 = num\.binop \+ v16, v17\n  jump b1\(v19, v18\)/);
  });

  it("m1: a top-level await in the entry module generates an init coroutine", async () => {
    const out = await compileSource("const x = await 1;\nconsole.log(x);\n");
    const mod = lowerModuleHirToMir1(only(out), programViewOf(out.program));
    assert.deepEqual(verifyModule(mod, mod.funcs, STAGE_GENERIC), []);
    assert.ok(mod.defs.includes("demo:main.ts#<init>@step"));
    assert.match(printModule(mod), /switch v\d+/);
  });

  it("resume loads are independent SSA operations bound to the step parameters", async () => {
    const out = await compileSource("function* g(x: number) { try { yield x; yield x + 1; } catch (e) { throw e; } } g(1);");
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const fn = mod.funcs.find(f => f.coroStep);
    const b = fn.body;
    const resumes = b.edges(b.entryBlock).slice(1);
    assert.equal(resumes.length, 2);
    for (const { target } of resumes) {
      const [value, mode] = b.instsOf(target);
      assert.equal(b.op(value), OP_CORO_LOAD_VALUE);
      assert.equal(b.op(mode), OP_CORO_LOAD_MODE);
      assert.notEqual(b.unwindBlock(target), b.unwindBlock(b.entryBlock));
    }
    const load = b.firstInst(resumes[0].target);
    b.setA(load, fn.params[1]);
    assert.ok(verifyFunc(mod, fn, STAGE_GENERIC).some(e => e.includes("invalid coroutine resume parameter")));
  });

  it("m1-corosplit: a generator splits into start and step functions with no suspend left, values across yield go through frame slots, passes STAGE_GENERIC", async () => {
    const out = await compileSource("function* g(n: number): Generator<number> { let s = 0; for (let i = 0; i < n; i++) { s += i; yield s; } }\nfor (const x of g(3)) console.log(x);\n");
    const mod = lowerModuleHirToMir1(only(out), programViewOf(out.program));
    assert.deepEqual(verifyModule(mod, mod.funcs, STAGE_GENERIC), []);
    const text = printModule(mod);
    assert.equal(printModule(lowerModuleHirToMir1(only(out), programViewOf(out.program))), text);
    assert.ok(mod.defs.includes("demo:main.ts#g@step"));
    assert.doesNotMatch(text, /suspend|coro\.mode/);
    assert.match(text, /coro\.save/);
    assert.match(text, /coro\.load/);
    assert.match(text, /switch v\d+/);
  });

  it("m1-corosplit: the entry block, which every resume runs again, does not write the frame", async () => {
    const out = await compileSource("function* g(a: number, b = a) { try { a++; b++; } catch { return; } yield a; yield a + b; }\ng(1);\n");
    const mod = lowerModuleHirToMir1(only(out), programViewOf(out.program));
    const body = mod.funcs.find(f => f.coroStep).body;
    const text = printModule(mod);
    assert.ok(body.instsOf(body.entryBlock).length > 0);
    assert.ok(body.instsOf(body.entryBlock).every(i => body.op(i) !== OP_CORO_SAVE), text);
    assert.match(text, /coro\.save/);
  });

  it(`m1-corosplit: a coroutine without std in the program reports an ICE "needs the std language item"`, async () => {
    const out = await compileSource("async function f(): Promise<number> { return await 1; }\nf();\n");
    const view = programViewOf(out.program);
    assert.throws(() => lowerProgramDev(view, out.hirModules), /needs std's @lang asyncStart/);
  });

  it("m3: the default instance replaces LocalTypeId with ProgramTypeId and the exit satisfies STAGE_OPT", async () => {
    const out = await compileSource(fixture("template"));
    const view = programViewOf(out.program);
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    for (const fn of mod.funcs) {
      const inst = instantiateDefault(view, mod, fn);
      assert.deepEqual(verifyFunc(mod, inst.func, STAGE_OPT), []);
      // a string type the frontend adds after assembly (t5 COERCE) is not in localToGlobal: fall back to a structurally equal program type or MTY_STRING
      assert.match(printFunc(mod, inst.func), /convert\.coerce v\d+, (t\d+|string)/);
    }
  });

  it("m4 lowers a union receiver's constant numeric index to one property-table read (no runtime array split)", async () => {
    const out = await compileSource("class C { 0 = 7; } export function first(x: C | number[]): number { const n = x[0]; if (n > 0) return n; return 0; }");
    const view = programViewOf(out.program);
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const insts = mod.funcs.map((fn) => instantiateDefault(view, mod, fn));
    for (const inst of insts) lowerOpenPoly(view, inst);
    const first = funcText(mod, insts, "#first");
    assert.match(first, /get\.table.*"0"/);
    assert.doesNotMatch(first, /arr\.get|array\.isArray/);
  });

  it("m4 retains numeric property names after m3 widens a shared integer index", async () => {
    const out = await compileSource("export function first(x: string | string[]): string | undefined { return x[0]; }");
    const view = programViewOf(out.program);
    const mod = lowerModuleMir1(only(out), view);
    const inst = mod.funcs.map(fn => instantiateDefault(view, mod, fn)).find(item => item.defKey.endsWith("#first"));
    const body = inst.func.body;
    const [get] = [...body.blockOrder()].flatMap(b => [...body.instsOf(b)]).filter(i => body.op(i) === OP_ELEM_GET);
    assert.notEqual(get, undefined);
    const index = body.newValue(VK_INST, MTY_INT, -1);
    const key = body.newValue(VK_INST, MTY_NUMBER, -1);
    const block = body.blockOf(get), site = body.instSites.get(get);
    body.insertInstBefore(block, get, packWord0(OP_CONST_I32), index, 0, 0, site);
    body.insertInstBefore(block, get, packWord0(OP_CONVERT_WIDEN), key, index, MTY_NUMBER, site);
    body.setB(get, key);
    lowerOpenPoly(view, inst);
    assert.match(printFunc(mod, inst.func), /get\.table.*"0"/);
  });

  it("m4 lowers an array intersection's optional structural property without a std member", async () => {
    const out = await compileSource("export function tag(x: (number[] & { tag: string }) | undefined): string | undefined { return x?.tag; }");
    const view = programViewOf(out.program);
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const insts = mod.funcs.map((fn) => instantiateDefault(view, mod, fn));
    for (const inst of insts) lowerOpenPoly(view, inst);
    assert.match(funcText(mod, insts, "#tag"), /get\.table.*"tag"/);
  });

  it("m4-lower-open-poly: dev fast path, class fields → field.get / field.set, public methods → send.table, console is the std implementation", async () => {
    const out = await compileSource(fixture("class"), ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const only = (o) => o.hirModules.get("demo:main.ts");
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    assert.match(printModule(mod), /class\.new[^]*call @"demo:main\.ts#Counter\.constructor", v1, v0/);
    const insts = mod.funcs.map((fn) => instantiateDefault(view, mod, fn));
    for (const inst of insts) lowerOpenPoly(view, inst);
    // type ids depend on the program's type pool (std's modules come first in initOrder): compare with them named
    const tick = funcText(mod, insts, "#Counter.tick");
    const [, tc, tn] = /\(v0: (t\d+)\) -> (t\d+) \{/.exec(tick) ?? [];
    assert.equal(tick.replaceAll(`${tc})`, "C)").replaceAll(`${tn} `, "N ").replaceAll(`${tn} {`, "N {").replaceAll(`: ${tn} =`, ": N ="), `method @"demo:main.ts#Counter.tick"(v0: C) -> N {
b0:
  v1: N = field.get v0, @"demo:main.ts#Counter", "count"
  v2: N = field.get v0, @"demo:main.ts#Counter", "step"
  v3: N = num.binop + v1, v2
  field.set v0, @"demo:main.ts#Counter", "count", v3
  v4: N = field.get v0, @"demo:main.ts#Counter", "count"
  return v4
}`);
    const init = funcText(mod, insts, "#<init>");
    assert.match(init, /call @"demo:main\.ts#Counter\.constructor", v1, v0/);
    // `const c` is only used by top-level code: an init local (PERF3-4), the receiver is the new instance itself
    assert.match(init, /send\.table v1, "tick"/);
    assert.match(init, /call @"std:src\/text\/console\.ts#Console\$log", v\d+/);
  });

  it("REV4-1: explicit assertions on handler slots survive even without a narrowing use", async () => {
    // Node erases assertions. A property read in a trace would throw even if the assertion itself vanished.
    const out = await compileSource(`
      type Row = { v: number };
      export function nonNull(rows: Row[]): unknown {
        while (true) {
          try { const p: Row | undefined = rows[0]; return p!; }
          catch { return false; }
        }
      }
      export async function cast(rows: Row[]): Promise<unknown> {
        while (true) {
          try { const p: Row | undefined = rows[0]; await null; return p as Row; }
          catch { return false; }
        }
      }
    `, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
    const insts = instantiateModuleDev(view, mod);
    for (const [name, read] of [["#nonNull", OP_LOCAL_GET], ["#cast@step", OP_CORO_LOAD]]) {
      const fn = insts.find(inst => inst.defKey.endsWith(name))?.func;
      assert.ok(fn, name);
      const body = fn.body;
      assert.ok(body.blockOrder().some(b => body.instsOf(b).some(i => {
        if (body.op(i) !== OP_CONVERT_CHECK) return false;
        const src = body.resolve(body.a(i));
        return body.valueKind(src) === VK_INST && body.op(body.valueDef(src)) === read;
      })), printFunc(mod, fn));
    }
  });

  it("m4-legalize-rep: an array index read is a value, used as number it gets a checked rep.unbox (R1′); a global is a Value slot: numbers are boxed on write, unboxed with a check on read", async () => {
    // forof.ts plus a function that reads `xs` and `sum`: module bindings a function uses stay global slots (bindings only
    // the top-level code uses are init locals, PERF3-4)
    const src = `${fixture("forof")}function report(): number { return sum + xs.length; }\nconsole.log(report());\n`;
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const only = (o) => o.hirModules.get("demo:main.ts");
    const mod = lowerModuleMir1(only(out), programViewOf(out.program));
    const insts = mod.funcs.map((fn) => instantiateDefault(view, mod, fn));
    for (const inst of insts) {
      lowerOpenPoly(view, inst);
      legalizeRep(view, inst);
      insertDrc(view, inst);
    }
    const text = funcText(mod, insts, "#<init>");
    assert.match(text, /v11: boolean bool = num\.cmp < v8, v10\n  v12: boolean bool = bool\.not v11\n  br v12, b2, b3/);
    const [, num] = /v13: (t\d+) value = arr\.get v\d+, v8/.exec(text) ?? [];
    assert.ok(num !== undefined, text);
    assert.match(text, new RegExp(`${num} f64 = rep\\.unbox v13, _ !checked`));
    assert.match(text, /rc\.inc v\d+\n  global\.set @"demo:main\.ts#xs", v\d+\n  rc\.dec v\d+/);
    // module globals are always Value slots: numbers are boxed on write and unboxed with a check on read
    assert.match(text, /(v\d+): t\d+ value = rep\.box v5\n[^]*?rc\.inc \1\n  global\.set @"demo:main\.ts#sum", \1\n/);
    assert.match(text, new RegExp(`(v\\d+): ${num} value = global\\.get @"demo:main\\.ts#sum"(?: !static)?\\n  v\\d+: ${num} f64 = rep\\.unbox \\1, _ !checked`));
    assert.doesNotMatch(text, /rc\.inc v5\n/);
  });

  it("m1: closures: capture boxes, env.get, zero-capture top-level functions are static closures, zero-capture arrows in expression position are allocated as usual", async () => {
    const out = await compileSource("function top(x: number): number { return x + 1; }\nfunction mk(): () => number { let n = 0; return () => ++n; }\nconst f = top;\nconst g = (y: number): number => y;\nconsole.log(f(1), g(2), mk()());\n");
    const text = printModule(lowerModuleMir1(only(out), programViewOf(out.program)));
    assert.match(text, /closure\.static @"demo:main\.ts#top"/);
    // `const g = (y) => y` is a function value named by NamedEvaluation: its declaration is the checker-emitted `$local.$fn`
    // (no longer a synthesized `$arrow<n>`), still allocated by closure.make with zero captures and stored into `g`
    // `g` is only used by top-level code: an init local (PERF3-4), called through the closure value directly
    assert.match(text, /(v\d+): t\d+ = closure\.make @"demo:main\.ts#\$local\.\$fn", 0\n[^]*call\.closure \1, /);
    assert.doesNotMatch(text, /closure\.static @"demo:main\.ts#\$local/);
    // MIR₁ capture boxes register in the ZCT by default.
    assert.match(text, /box\.new v\d+, 0\n/);
    assert.match(text, /fn @"demo:main\.ts#mk\.\$arrow\d+"\(env v\d+; \) -> /);
    assert.match(text, /env\.get v\d+, 0/);
  });

  it("m1: try / finally: the handler block has one parameter, the exception value; the finally join block carries exitKind; locals rewritten in try go through local slots", async () => {
    const out = await compileSource("function f(n: number): number {\n  let x = 0;\n  try { x = 1; if (n > 0) throw 'e'; x = 2; } catch (e) { return x; } finally { x = x + 10; }\n  return x;\n}\nconsole.log(f(1), f(0));\n");
    const text = printModule(lowerModuleMir1(only(out), programViewOf(out.program)));
    assert.match(text, /slots \[t\d+(, t\d+)?\]/);
    assert.match(text, /local\.set 0, /);
    assert.match(text, /unwind b\d+/);
    assert.match(text, /\(v\d+: i32, v\d+: unknown/);
    assert.match(text, /switch v\d+ \[default b\d+, 1: b\d+, 2: b\d+\]/);
  });

  it("m1: an integer constant switch checks i32 before SWITCH; string cases use a === comparison chain", async () => {
    const out = await compileSource("function f(n: number, s: string): number {\n  switch (n) { case 1: return 1; case 2: return 2; }\n  switch (s) { case 'a': return 3; }\n  return 0;\n}\nconsole.log(f(1, 'a'));\n");
    const text = printModule(lowerModuleMir1(only(out), programViewOf(out.program)));
    assert.match(text, /num\.is_i32 v0/);
    assert.match(text, /switch v\d+ \[default b\d+, 1: b\d+, 2: b\d+\]/);
    assert.match(text, /strict\.eq === v1, v\d+/);
  });

  it("dispatches named module constants and keeps the first duplicate string case", async () => {
    const out = await compileSource(`const A = 1, S = "b";
function f(n: number, s: string): number {
  const B = 2;
  switch (n) { case A: return 1; case B: return 2; }
  switch (s) { case S: return 3; default: return 4; case "a": return 5; case "b": return 6; }
}
console.log(f(0, "b"));`);
    const text = printModule(lowerModuleMir1(only(out), programViewOf(out.program)));
    assert.match(text, /switch v\d+ \[default b\d+, 1: b\d+, 2: b\d+\]/);
    // two distinct string labels compare one by one (switch-dispatch.ts; four or more go through the header hash, mir-string-dispatch.test.mjs)
    assert.doesNotMatch(text, /str\.cmp|string\.hash/);
    assert.equal((text.match(/strict\.eq/g) ?? []).length, 2);
  });

  it("per-pass verification of the dev pipeline (verifyEach): all samples of test/fixtures/dev pass STAGE_INSTANCE", async () => {
    for (const name of DEV_FIXTURES) {
      const out = await compileSource(readFileSync(join(DEV_DIR, `${name}.ts`), "utf8"), ({ stdClosure: true }));
      const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
      const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
      assert.doesNotThrow(() => instantiateModuleDev(view, mod, undefined, true), name);
    }
  });

  it("the whole dev pipeline verified pass by pass passes STAGE_INSTANCE (7 samples)", async () => {
    for (const name of ["hello", "arith", "control", "letconst", "class", "template", "forof"]) {
      const out = await compileSource(fixture(name), ({ stdClosure: true }));
      const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
      const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
      assert.doesNotThrow(() => instantiateModuleDev(view, mod, undefined, true), name);
    }
  });

  it("m4: every write of an exported global sets the TDZ flag, looking at this module only (whoever imports it)", async () => {
    const out = await compileSource("function three(): number { return 3; }\nexport const counter = three();\nconst local = three() + 1;\nconsole.log(counter, local);\n", ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
    const insts = instantiateModuleDev(view, mod);
    const init = funcText(mod, insts, "#<init>");
    assert.match(init, /tdz\.mark @"demo:main\.ts#counter"/);
    assert.doesNotMatch(init, /tdz\.mark @"demo:main\.ts#local"/);
  });

  it("m4-peephole-drc: an allocation counted right after is promoted to unregistered birth (0→1), one returned to the caller is not; the certificate passes", async () => {
    const src = "function mk(): () => number { let n = 0; return () => ++n; }\nlet keep: () => number = () => 0;\n" +
      "function set(): void { keep = () => 2; }\nset();\nconsole.log(mk()(), keep());\n";
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
    const insts = instantiateModuleDev(view, mod);
    // capture box → rep.box → initial rc.inc of closure.make: the box is promoted; the closure itself is returned, not counted, stays 0
    const mk = funcText(mod, insts, "#mk");
    assert.match(mk, /(v\d+): t\d+ ref = box\.new v\d+, 1\n {2}(v\d+): t\d+ value = rep\.box \1\n[^]*closure\.make @"demo:main\.ts#mk\.\$arrow\d+", 0, \2\n {2}rc\.inc \2\n/);
    // the new closure written into a global: rep.box → old value of global.get → rc.inc → global.set
    const set = funcText(mod, insts, "#set");
    assert.match(set, /closure\.make @"demo:main\.ts#[^"]*", 1\n[^]*global\.get @"demo:main\.ts#keep"(?: !static)?\n {2}rc\.inc v\d+\n {2}global\.set @"demo:main\.ts#keep"/);
  });
});

describe("isArrayLike: shared array representation", () => {
  it("unions of tuples, array intersections and resolved deferred types are array-like (release inlining, object-record-unified)", () => {
    const table = new TypeTable();
    const str = table.internString(), num = table.internNumber();
    const pair = (k) => table.internTuple([{ kind: TUP_REQ, type: table.internLitString(k) }, { kind: TUP_REQ, type: num }], true);
    const tuples = table.internUnion([pair("ann"), pair("bob")]);
    assert.equal(isArrayLike(table, tuples), true);
    assert.equal(isArrayLike(table, table.internIntersection([table.internArray(num), table.internObject({ members: [{ name: "tag", type: str }] })])), true);
    assert.equal(isArrayLike(table, table.internUnion([pair("ann"), str])), false);
    assert.equal(isArrayLike(table, table.internUnion([table.internArray(num), table.internUndefined()])), false);
  });
});

describe("static-vs-runtime narrowing invariants", () => {
  it("preserves unary +x ToNumber on unnarrowed CLS_NUMBER values (+undefined -> NaN) and short-circuit && bypassed left operand", async () => {
    const { emitModuleUnit } = await import("../src/emit/runtime/m5-program-units.ts");
    const { emitSupportUnit } = await import("../src/emit/ir/m5-support.ts");
    const { loadAbiManifest } = await import("../src/emit/runtime/rt-signature.ts");
    const { checkoutAbi } = await import("./support/rt-table.mjs");

    const out = await compileSource(`
      export interface Item { readonly ok: boolean; }
      export interface Box { readonly n: number; readonly item: Item; }
      export function probePos(b: Box): boolean {
        const x = +b.n;
        return (+1) === x;
      }
      export function probeAnd(b: Box): boolean {
        const r = b.item && b.item.ok;
        return (r as unknown) === undefined;
      }
    `, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mir1 = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);

    const posFn = mir1.funcs.find((f) => mir1.def(f.defIdx).endsWith("#probePos"));
    const posMir1Text = printFunc(mir1, posFn);
    // `+b.n` kept `num.unop +` while `+1` eliminated UOP_POS (only 1 `num.unop +` in the body).
    assert.equal((posMir1Text.match(/num\.unop \+/g) ?? []).length, 1, posMir1Text);

    const andFn = mir1.funcs.find((f) => mir1.def(f.defIdx).endsWith("#probeAnd"));
    const andMir1Text = printFunc(mir1, andFn);
    // Short-circuit `&&` must NOT emit eager `convert.check` on the bypassed branch.
    assert.doesNotMatch(andMir1Text, /convert\.check/, andMir1Text);
    assert.match(andMir1Text, /convert\.widen .* !atuse/, andMir1Text);

    const insts = instantiateModuleDev(view, mir1, undefined, true);
    const andInst = insts.find((i) => i.defKey.endsWith("#probeAnd"));
    assert.doesNotMatch(printFunc(mir1, andInst.func), /rep\.unbox.*bool/, printFunc(mir1, andInst.func));

    const abi = loadAbiManifest(checkoutAbi);
    const ll = emitModuleUnit(view, mir1, insts, abi, undefined, { demand: new Set() }).llText;
    assert.match(ll, /lith_cg_to_number/, ll);
    const supportLl = emitSupportUnit(abi).llText;
    assert.match(supportLl, /define hidden zeroext i1 @"lith_cg_to_number"/, supportLl);
    assert.match(supportLl, /0x7FF8000000000000/, supportLl);
  });

  it("checks the result of await once, where it is awaited, and that of yield where it is used", async () => {
    const out = await compileSource(`
      export function* eqOnly(): Generator<number, boolean, number> {
        const x = yield 1;
        return (x as unknown) === undefined;
      }
      export async function awaited(p: Promise<number[]>): Promise<number> {
        const x = await p;
        return x.push(x.length);
      }
    `, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mir1 = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const insts = instantiateModuleDev(view, mir1, undefined, true);
    const eqStep = insts.find((i) => i.func.coroStep && i.defKey.includes("eqOnly"));
    const eqUndefText = printFunc(mir1, eqStep.func);
    assert.doesNotMatch(eqUndefText, /convert\.check/, eqUndefText);
    assert.doesNotMatch(eqUndefText, /rep\.unbox v3\b/, eqUndefText);

    const awaitStep = insts.find((i) => i.func.coroStep && i.defKey.includes("awaited"));
    const awaitText = printFunc(mir1, awaitStep.func);
    assert.equal([...awaitText.matchAll(/convert\.check|rep\.unbox v3\b/g)].length, 1, awaitText);
  });
});

describe("a checked element store", () => {
  it("evaluates the index and the value before the check of its receiver", async () => {
    const out = await compileSource("export function store(u: unknown): void { let i = 0; const a = u as number[]; a[i++] = i++; }\n");
    const text = printModule(lowerModuleHirToMir1(only(out), programViewOf(out.program)));
    const tail = text.slice(0, text.lastIndexOf("elem.set"));
    assert.ok(tail.lastIndexOf("convert.check") > tail.lastIndexOf(".add"), text);
  });
});

describe("m1-corosplit: dead frame slots", () => {
  it("a suspension clears the slot of a value that nothing reads after it", async () => {
    const out = await compileSource("async function f() { const buf = [1]; await 0; console.log(buf.length); for (;;) await 0; }\nf();\n");
    const mod = lowerModuleHirToMir1(only(out), programViewOf(out.program));
    const { body } = mod.funcs.find(f => f.coroStep);
    const cleared = body.blockOrder().flatMap(b => body.instsOf(b)).filter(i => {
      if (body.op(i) !== OP_CORO_SAVE) return false;
      return body.valueOperands(i).some(v => body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_CONST_UNDEF);
    });
    assert.ok(cleared.length > 0, printModule(mod));
  });
});

describe("m1-corosplit: clearing writes", () => {
  it("each dead value is cleared once: the writes grow with the suspensions, not with their square", async () => {
    const cleared = async n => {
      const steps = Array.from({ length: n }, (_, i) => `const a${i} = [${i}]; await 0; console.log(a${i}[0]);`).join("\n");
      const out = await compileSource(`async function f() {\n${steps}\n}\nf();\n`);
      const { body } = lowerModuleHirToMir1(only(out), programViewOf(out.program)).funcs.find(f => f.coroStep);
      return body.blockOrder().flatMap(b => body.instsOf(b)).filter(i => body.op(i) === OP_CORO_SAVE &&
        body.valueOperands(i).some(v => body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_CONST_UNDEF)).length;
    };
    const [few, many] = [await cleared(10), await cleared(40)];
    assert.ok(few >= 9 && many <= 4 * few + 8, `${few} for 10, ${many} for 40`);
  });
});
