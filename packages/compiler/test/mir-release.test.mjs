// Per-pass unit tests of the release pipeline (mir/pipeline/release-pipeline.ts): hand-built MIR bodies test the rewrites of m3-simplify-cfg / m3-gvn-fold /
// m3-licm-bce and that STAGE_OPT still verifies afterwards; HIR of the real checker tests m2-solve-tfa + m3-specialize-access and --opt-bisect-limit.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { FK_INIT, MirModule } from "../src/mir/ir/body.ts";
import {
  MTY_BOOLEAN, MTY_NUMBER, MTY_UNDEFINED, MTY_UNKNOWN, OP_CONVERT_WIDEN, OP_CONST_BOOL, OP_CONST_UNDEF, OP_STRICT_EQ, OP_CONVERT_CHECK, OP_NUM_BINOP, OP_NUM_CMP, OP_TDZ_CHECK, OP_TDZ_MARK,
  BIRTH_REGISTER_ZCT, OP_ARR_NEW, OP_ELEM_GET, OP_FIELD_GET, OP_FIELD_SET, OP_PROP_GET, OP_STR_CONCAT, packWord0,
  IN_STRBUF_NEW, IN_STRBUF_STRING, OP_INTRINSIC, OP_NULLISH_TEST,
} from "../src/mir/ir/ops.ts";
import { TY_ARRAY } from "../src/hir/types/types.ts";
import { HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NUM, HK_LIT_STR } from "../src/hir/schema.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { STAGE_INSTANCE, STAGE_OPT, assertCertified, certOraclesOf, certifyFunc, verifyFunc } from "../src/mir/verification/verify.ts";
import { computeLoops } from "../src/mir/analysis/derived.ts";
import { simplifyCfg } from "../src/mir/optimization/m3-simplify-cfg.ts";
import { gvnFold } from "../src/mir/optimization/m3-gvn-fold.ts";
import { licm } from "../src/mir/optimization/m3-licm-bce.ts";
import { threadGuards } from "../src/mir/optimization/m3-thread-guards.ts";
import { extractSummary } from "../src/mir/facts/m2-extract-summary.ts";
import { solveTfa } from "../src/mir/facts/m2-solve-tfa.ts";
import { MANDATORY_PASSES, RELEASE_PASSES, modulesEnteredEarly, runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { canThrowAfterRepLegalize, checkedNarrow, provenNarrowOf } from "../src/mir/facts/release-facts.ts";
import { REP_F64, REP_REF, REP_VALUE, REP_VOID, OP_GLOBAL_GET, MTY_VOID, OP_CALL_CLOSURE, OP_SEND, OP_SEND_TABLE, OP_ARR_GET, OP_ARR_LEN, OP_STR_JOIN, VK_INST } from "../src/mir/ir/ops.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { returnsNothing } from "../src/mir/facts/m2-void-returns.ts";
import { calleeSig } from "../src/mir/legalization/m4-legalize-rep.ts";
import { overrideProgramView, programViewOf } from "../src/mir/ir/program-view.ts";
import { BOP_ADD, BOP_LT, BOP_MUL, NO_TYPES, addCounterLoop, entryBody, newFunc, numConst } from "./support/mir.mjs";
import { FIXTURES, compileSource } from "./support/front-end.mjs";

/** Inlining passes turned off by cases that look only at specialization. */
const NO_INLINE = new Set(["m3-inline-hof", "m3-inline-small"]);

/**
 * The `convert.check`s of a printed function other than the R1 result guard of a closure call. A method call whose read can
 * be shadowed by an own data property calls that property as a closure (t5-calls selectedMethodCall, c15-sys2fix); its
 * result check is the dynamic-return contract, not a check of an argument.
 */
function argumentChecks(text) {
  const defs = new Map([...text.matchAll(/^\s*(v\d+): [^=]*= (.*)$/gm)].map(m => [m[1], m[2]]));
  return [...text.matchAll(/convert\.check (v\d+)/g)].filter(m => !defs.get(m[1])?.startsWith("call.closure")).map(m => m[0]);
}

/** Narrow representation facts of a hand-built function: parameter representations default to all f64 (`reps` can change). */
const VIEW = { types: NO_TYPES };
const factsOf = (t, reps = t.params.map(() => REP_F64)) => provenNarrowOf(VIEW, t.body, t.params, reps);

/** Runs one pass, flattens aliases, asserts STAGE_OPT verifies clean and returns the printed text. */
function after(t, pass) {
  pass(t.body);
  t.body.flattenAliases();
  assert.deepEqual(verifyFunc(t.mod, t.fn, STAGE_OPT), []);
  return printFunc(t.mod, t.fn);
}

describe("m3-simplify-cfg", () => {
  it("a br on a constant condition folds to jump, dead blocks are removed, a single-edge chain merges into one block", () => {
    const t = newFunc(0);
    const { b } = t;
    const yes = b.newBlock();
    const no = b.newBlock();
    const c = b.emit(OP_CONST_BOOL, MTY_BOOLEAN, 1, 0);
    b.br(c, yes, no);
    b.sealBlock(yes);
    b.sealBlock(no);
    b.cur = yes;
    b.ret(numConst(b, 1));
    b.cur = no;
    b.ret(numConst(b, 2));
    assert.equal(after(t, simplifyCfg), `fn @"test:m.ts#f"() -> number {
b0:
  v0: boolean = const.bool true
  v1: number = const.num 1
  return v1
}`);
  });

  it("a block parameter receiving the same value on all edges becomes that value; with different values it stays", () => {
    const t = newFunc(2);
    const { b, body, params } = t;
    const l = b.newBlock();
    const r = b.newBlock();
    const join = b.newBlock();
    const same = body.newValue(3, MTY_NUMBER, join); // VK_BLOCK_PARAM
    const diff = body.newValue(3, MTY_NUMBER, join);
    body.setBlockParams(join, [same, diff]);
    const c = b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[0], params[1], BOP_LT);
    b.br(c, l, r);
    b.sealBlock(l);
    b.sealBlock(r);
    b.cur = l;
    b.jump(join, [params[0], params[0]]);
    b.cur = r;
    b.jump(join, [params[0], params[1]]);
    b.sealBlock(join);
    b.cur = join;
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, same, diff, BOP_ADD));
    const text = after(t, simplifyCfg);
    assert.match(text, /\(v\d+: number\):\n {2}v\d+: number = num\.binop \+ v0, v\d+/);
    // only one block parameter left (the two incoming edges passed v0 and v1)
    assert.match(text, /\nb\d+\(v\d+: number\):\n/);
    assert.match(text, /\(v0\)/);
    assert.match(text, /\(v1\)/);
  });
});

describe("m3-gvn-fold", () => {
  it("dominated repeats of pure instructions, the same convert.check and tdz.check of the same global are removed; x + (-0) → x", () => {
    const t = newFunc(2);
    const { b, mod, params } = t;
    const g = mod.internDef("test:m.ts#g");
    const name = mod.internString("g");
    b.emit(OP_TDZ_CHECK, 0, g, name);
    const s1 = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[1], BOP_ADD);
    const s2 = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[1], BOP_ADD);
    // a parameter may be a Value (unchecked): its check stays, the same check only once
    const c1 = b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER);
    b.emit(OP_TDZ_CHECK, 0, g, name);
    const c2 = b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER);
    const z = b.emit(OP_NUM_BINOP, MTY_NUMBER, c2, numConst(b, -0), BOP_ADD);
    const m = b.emit(OP_NUM_BINOP, MTY_NUMBER, c1, z, BOP_MUL);
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, m, b.emit(OP_NUM_BINOP, MTY_NUMBER, s1, s2, BOP_MUL), BOP_ADD));
    assert.equal(after(t, (body) => gvnFold(body, VIEW, factsOf(t, [REP_VALUE, REP_VALUE]))), `fn @"test:m.ts#f"(v0: number, v1: number) -> number {
b0:
  tdz.check @"test:m.ts#g", "g"
  v2: number = num.binop + v0, v1
  v4: number = convert.check v0, number
  v8: number = num.binop * v4, v4
  v9: number = num.binop * v2, v2
  v10: number = num.binop + v8, v9
  return v10
}`);
  });

  it("the same instruction in two branches that do not dominate each other stays in both; constant comparisons fold", () => {
    const t = newFunc(2);
    const { b, params } = t;
    const l = b.newBlock();
    const r = b.newBlock();
    const k = b.emit(OP_NUM_CMP, MTY_BOOLEAN, numConst(b, 1), numConst(b, 2), BOP_LT);
    b.br(k, l, r);
    b.sealBlock(l);
    b.sealBlock(r);
    b.cur = l;
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[1], BOP_MUL));
    b.cur = r;
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[1], BOP_MUL));
    const text = after(t, (body) => gvnFold(body, VIEW, factsOf(t)));
    assert.match(text, /v\d+: boolean = const\.bool true/);
    assert.equal(text.match(/num\.binop \*/g).length, 2);
  });

  it("the exception edge leaves from the source block entry: a value in a try block is not the first occurrence for the handler's same instruction", () => {
    const t = newFunc(2);
    const { b, body, params } = t;
    const tryB = b.newBlock();
    const handler = b.newBlock();
    const exc = body.newValue(3, MTY_NUMBER, handler);
    body.setBlockParams(handler, [exc]);
    b.jump(tryB);
    b.sealBlock(tryB);
    b.cur = tryB;
    body.setUnwindBlock(tryB, handler);
    const v = b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER);
    b.ret(v);
    b.cur = handler;
    b.ret(b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER));
    const text = after(t, (bd) => gvnFold(bd, VIEW, factsOf(t, [REP_VALUE, REP_VALUE])));
    assert.equal(text.match(/convert\.check/g).length, 2);
  });
});

describe("m3-gvn-fold: same-type check after widening", () => {
  it("convert.check(convert.widen(x), type of x): x itself when x is a narrow representation; the check stays when x may be Value", () => {
    for (const rep of [REP_F64, REP_VALUE]) {
      const t = newFunc(1);
      const { b, params } = t;
      const w = b.emit(OP_CONVERT_WIDEN, MTY_UNKNOWN, params[0], MTY_UNKNOWN);
      b.ret(b.emit(OP_CONVERT_CHECK, MTY_NUMBER, w, MTY_NUMBER));
      const text = after(t, (body) => gvnFold(body, VIEW, factsOf(t, [rep])));
      if (rep === REP_F64) assert.match(text, /return v0/, text);
      else assert.match(text, /convert\.check/, text);
    }
  });
});

describe("release: tdz.check with F_TDZ_EARLY is removed in modules that are never entered early", () => {
  /** module key → globals of other modules it references (one global.get per reference). */
  function program(initOrder, refs, entryInitOrders = [initOrder]) {
    const insts = initOrder.map((key) => {
      const mod = new MirModule(key, NO_TYPES);
      const { body, b } = entryBody();
      for (const to of refs[key] ?? []) b.emit(OP_GLOBAL_GET, MTY_NUMBER, mod.internDef(`${to}#g`), 0);
      b.ret(-1);
      return { module: mod, func: { body } };
    });
    return modulesEnteredEarly({ initOrder, entryInitOrders, canonical: (k) => k }, insts);
  }
  it("a module initialized first referencing a later one → the latter may be entered early, propagated along its references; referencing only earlier modules does not count", () => {
    const early = program(["std:a.ts", "std:b.ts", "std:c.ts", "app:main.ts"], {
      "std:a.ts": ["std:b.ts"],      // a initializes before b yet references b: b may be entered early
      "std:b.ts": ["std:c.ts"],      // b may be entered early, so may c which it references
      "app:main.ts": ["std:a.ts"],   // main references the earlier-initialized a: does not make a early
    });
    assert.deepEqual([...early].sort(), ["std:b.ts", "std:c.ts"]);
    assert.deepEqual([...program(["std:a.ts", "app:m.ts"], { "app:m.ts": ["std:a.ts"] })], []);
  });
  it("each entry has its own order: a module initialized first in the main entry may not be initialized in a Worker yet", () => {
    const refs = { "app:a.ts": ["app:b.ts"] };
    assert.deepEqual([...program(["app:b.ts", "app:a.ts"], refs)], []);
    assert.deepEqual([...program(["app:b.ts", "app:a.ts"], refs, [["app:b.ts", "app:a.ts"], ["app:a.ts", "app:b.ts"]])], ["app:b.ts"]);
  });
  it("disjoint entry modules can both depend on an already initialized shared module", () => {
    const keys = "app:keys.ts", shared = "app:shared.ts", main = "app:main.ts", worker = "app:worker.ts";
    const refs = { [main]: [shared], [worker]: [shared], [shared]: [keys] };
    assert.deepEqual([...program([keys, shared, main, worker], refs, [[keys, shared, main], [keys, shared, worker]])], []);
  });
});

describe("m3-licm-bce (LICM)", () => {
  it("pure instructions depending only on values outside the loop are hoisted to the preheader; ones depending on the induction variable stay", () => {
    const t = newFunc(1);
    const { b, params } = t;
    // the step is p0 * p0 computed in the loop: it does not depend on the induction variable and should be hoisted.
    addCounterLoop(t, () => b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[0], BOP_MUL));
    assert.equal(computeLoops(t.body).length, 1);
    const text = after(t, (body) => licm(body, VIEW, () => factsOf(t)));
    const entry = text.split(/\n(?=b\d)/)[1];
    assert.match(entry, /num\.binop \* v0, v0/);
    assert.match(entry, /const\.num 10/);
    assert.doesNotMatch(entry, /num\.binop \+/);
  });
});

describe("m3-specialize-access: the implementation is chosen by the class before the upcast", () => {
  it("a receiver found only as Base, with Sub.m chosen by the element's static class Sub, is first looked up as Sub and then enters the copy of Sub.m", async () => {
    const src = readFileSync(join(FIXTURES, "../../../../../tests/trace/own/devirt-unproven-receiver.ts"), "utf8");
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mods = [...out.hirModules.values()].map((seg) => lowerModuleMir1(seg, view));
    const optimized = runReleasePasses(view, mods).modules.find(m => m.mir1.moduleKey === "demo:main.ts");
    const promoted = printFunc(optimized.mir1, optimized.instances.find(i => i.defKey.endsWith("#<init>")).func);
    // Use the unpromoted allocation as an independent witness of Sub's type ID.
    const r = runReleasePasses(view, mods, { disabled: new Set(["m3-sroa-object"]) });
    const main = r.modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
    const init = main.instances.find((i) => i.defKey.endsWith("#<init>"));
    const text = printFunc(main.mir1, init.func);
    // every object whose field Sub reads is a value checked as Sub or a new Sub (or dispatch tables, not devirtualized)
    const sub = /: (t\d+) ref = class\.new @"demo:main\.ts#Sub"/.exec(text)?.[1];
    assert.ok(sub !== undefined, text);
    // Virtual dispatch alone is insufficient: the aliased Sub[] read must still fail R1.
    assert.match(text, new RegExp(`convert\\.check v\\d+, ${sub}\\b`), text);
    assert.match(promoted, new RegExp(`convert\\.check v\\d+, ${sub}\\b`), promoted);
    const reads = [...text.matchAll(/field\.get (v\d+), @"demo:main\.ts#Sub"/g)];
    for (const m of reads) {
      const def = new RegExp(`\\b${m[1]}: ${sub} \\S+ = (convert\\.check v\\d+, ${sub}|class\\.new)`).exec(text);
      assert.ok(def !== null, `${m[1]} is not checked as Sub before Sub's fields are read:\n${text}`);
    }
  });
});

describe("m3-specialize-access: an optional parameter that gives up specialization leaves no check behind", () => {
  const SRC = `
interface HasX { x: number }
class Box {
  m(a: HasX, b?: HasZ): number { return a.x; }
  n(a: HasX, v?: void): number { return a.x; }
}
const wide = { x: 1, y: 2 };
interface HasZ { z: number }
class Lookalike { z = 2; }
const look = new Lookalike();
const noop = (): void => {};
export function giveUp(o: Box): number { return o.m(wide, look); }
export function voidOpt(o: Box): number { return o.n(wide, noop()); }
`;
  async function run() {
    const out = await compileSource(SRC, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: NO_INLINE });
    return (suffix) => printFunc(r.modules[0].mir1, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
  }
  it("a later optional argument that gives up leaves no convert.check of an earlier argument behind", async () => {
    const text = await run();
    const t = text("#giveUp");
    assert.doesNotMatch(t, /call @"demo:main\.ts#Box\.m"/, t);
    assert.deepEqual(argumentChecks(t), [], t);
  });
  it("a `() => void` return value passed to an optional parameter specializes without a spurious check", async () => {
    const t = (await run())("#voidOpt");
    assert.match(t, /call @"demo:main\.ts#Box\.n"/, t);
  });
});

describe("m3-gvn-fold: type tests", () => {
  it("is.number (a number widened to unknown): always true for a narrow representation; not folded when it may be Value", async () => {
    const { IN_IS_NUMBER } = await import("../src/hir/intrinsics/registry-defs.ts");
    const { INTR_REGISTRY_BASE } = await import("../src/fe/shared/registry.ts");
    const { OP_INTRINSIC } = await import("../src/mir/ir/ops.ts");
    for (const rep of [REP_F64, REP_VALUE]) {
      const t = newFunc(1);
      const { b, body, params } = t;
      const w = b.emit(OP_CONVERT_WIDEN, MTY_UNKNOWN, params[0], MTY_UNKNOWN);
      b.ret(b.emit(OP_INTRINSIC, MTY_BOOLEAN, INTR_REGISTRY_BASE + IN_IS_NUMBER, body.allocExtra([1, w])));
      const text = after(t, (bd) => gvnFold(bd, VIEW, factsOf(t, [rep])));
      if (rep === REP_F64) assert.match(text, /const\.bool 1|const\.bool true/, text);
      else assert.match(text, /intrinsic is\.number/, text);
    }
  });
});

describe("m3-licm-bce (field reads)", () => {
  /** `for (x = p1; x < 10; x = x + o.f [; o.g = x])`: returns the printed text; uses the class field instructions directly. */
  function fieldLoop(write) {
    const t = newFunc(2);
    const { b, body, mod, params } = t;
    const X = 1;
    b.declareVar(X, MTY_NUMBER);
    b.writeVar(X, b.cur, params[1]);
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    b.jump(header);
    b.cur = header;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(X), numConst(b, 10), BOP_LT), loopBody, exit);
    b.sealBlock(loopBody);
    b.cur = loopBody;
    const cls = mod.internDef("test:m.ts#C");
    const f = b.emit(OP_FIELD_GET, MTY_NUMBER, params[0], body.allocExtra([cls, mod.internString("f")]));
    const next = b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(X), f, BOP_ADD);
    if (write !== undefined) b.emit(OP_FIELD_SET, 0, params[0], body.allocExtra([cls, mod.internString(write), next]));
    b.writeVar(X, b.cur, next);
    b.jump(header);
    b.sealBlock(header);
    b.sealBlock(exit);
    b.cur = exit;
    b.ret(b.readVar(X));
    t.body.flattenAliases();
    const text = after(t, (bd) => licm(bd, VIEW, () => factsOf(t)));
    return text.split(/\n(?=b\d)/)[1];
  }

  it("a field read is hoisted when the loop writes no field of that name; not when it does; writes of other fields do not block", () => {
    assert.match(fieldLoop(undefined), /field\.get v0, @"test:m\.ts#C", "f"/);
    assert.match(fieldLoop("g"), /field\.get v0, @"test:m\.ts#C", "f"/);
    assert.doesNotMatch(fieldLoop("f"), /field\.get/);
  });
});

describe("m3-licm-bce (new preheader)", () => {
  it("when a predecessor outside the loop enters the header with br, a preheader is created (with the header's parameters) and invariants are hoisted into it", () => {
    const t = newFunc(2);
    const { b, body, params } = t;
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    const x = body.newValue(3, MTY_NUMBER, header);
    body.setBlockParams(header, [x]);
    const c0 = b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[0], params[1], BOP_LT);
    b.br(c0, header, exit, [params[0]], []);
    b.cur = header;
    const c = b.emit(OP_NUM_CMP, MTY_BOOLEAN, x, params[1], BOP_LT);
    b.br(c, loopBody, exit);
    b.cur = loopBody;
    const inv = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[1], params[1], BOP_MUL);
    b.jump(header, [b.emit(OP_NUM_BINOP, MTY_NUMBER, x, inv, BOP_ADD)]);
    b.cur = exit;
    b.ret(params[0]);
    const text = after(t, (body) => licm(body, VIEW, () => factsOf(t)));
    // entry → new block (arguments copied) → header; the multiply is in the new block
    const pre = text.split(/\n(?=b\d)/).find((blk) => /num\.binop \* v1, v1/.test(blk));
    assert.ok(pre !== undefined && /^b\d+\(v\d+: number\):/.test(pre), text);
    assert.match(pre, /jump b1\(v\d+\)/);
    assert.match(text, /br v3, b4\(v0\), b3/);
  });
});

describe("unbox checks inserted only at M4 (release-facts)", () => {
  /** A parameter `x` with Value representation (may be undefined): after M4, `x + 1` first does a checked unbox. */
  function valueParamLoop() {
    const t = newFunc(2);
    const { b, body, params } = t;
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    const i = body.newValue(3, MTY_NUMBER, header);
    body.setBlockParams(header, [i]);
    b.jump(header, [numConst(b, 0)]);
    b.cur = header;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, i, params[1], BOP_LT), loopBody, exit);
    b.cur = loopBody;
    const dead = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], numConst(b, 2), BOP_MUL); // nobody uses the result
    const z = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], numConst(b, -0), BOP_ADD);
    b.jump(header, [b.emit(OP_NUM_BINOP, MTY_NUMBER, i, z, BOP_ADD)]);
    b.cur = exit;
    b.ret(i);
    return { t, dead };
  }

  it("arithmetic whose operand may be Value is neither hoisted nor deleted as dead, and `x + (-0)` is not folded", () => {
    const { t } = valueParamLoop();
    const reps = [REP_VALUE, REP_F64];
    const text = after(t, (body) => { gvnFold(body, VIEW, factsOf(t, reps)); licm(body, VIEW, () => factsOf(t, reps)); });
    const entry = text.split(/\n(?=b\d)/)[1];
    assert.doesNotMatch(entry, /num\.binop/);
    assert.match(text, /num\.binop \* v0, v\d+/);
    assert.match(text, /num\.binop \+ v0, v\d+/);
  });

  it("the same function with an f64 parameter does all three", () => {
    const { t } = valueParamLoop();
    const text = after(t, (body) => { gvnFold(body, VIEW, factsOf(t)); licm(body, VIEW, () => factsOf(t)); });
    assert.doesNotMatch(text, /num\.binop \* v0/);
    assert.doesNotMatch(text, /num\.binop \+ v0/);
  });

  it("arr.get / arr.len / field.get / str.join with unnarrowed operands report canThrowAfterRepLegalize and block LICM check hoisting", () => {
    const t = newFunc(3); // v0: arr (REP_REF), v1: idx (REP_VALUE), v2: x (REP_VALUE)
    const { b, body, params } = t;
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    const k = body.newValue(3, MTY_NUMBER, header);
    body.setBlockParams(header, [k]);
    b.jump(header, [numConst(b, 0)]);
    b.cur = header;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, k, numConst(b, 1), BOP_LT), loopBody, exit);
    b.cur = loopBody;
    const getVal = b.emit(OP_ARR_GET, MTY_NUMBER, params[0], params[1]);
    const getInst = body.valueDef(getVal);
    const chk = b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[2], MTY_NUMBER);
    b.jump(header, [b.emit(OP_NUM_BINOP, MTY_NUMBER, k, b.emit(OP_NUM_BINOP, MTY_NUMBER, getVal, chk, BOP_ADD), BOP_ADD)]);
    b.cur = exit;
    b.ret(k);

    const narrowUnprovenIdx = factsOf(t, [REP_REF, REP_VALUE, REP_VALUE]);
    assert.equal(canThrowAfterRepLegalize(VIEW, body, getInst, narrowUnprovenIdx), true);
    const narrowProvenIdx = factsOf(t, [REP_REF, REP_F64, REP_VALUE]);
    assert.equal(canThrowAfterRepLegalize(VIEW, body, getInst, narrowProvenIdx), false);

    // With unproven index, LICM must NOT hoist loop-invariant convert.check above C1 into b0!
    const textBlocked = after(t, (bd) => licm(bd, VIEW, () => factsOf(t, [REP_REF, REP_VALUE, REP_VALUE])));
    const entryBlockText = textBlocked.split(/\n(?=b\d)/)[1];
    assert.doesNotMatch(entryBlockText, /convert\.check/, textBlocked);

    // Also verify OP_FIELD_GET and OP_ARR_LEN and OP_STR_JOIN in canThrowAfterRepLegalize:
    const t2 = newFunc(2);
    const cls = t2.mod.internDef("test:m.ts#C");
    const fg = t2.body.appendInst(t2.b.cur, packWord0(OP_FIELD_GET), t2.body.newValue(VK_INST, MTY_NUMBER, -1), t2.params[0], t2.body.allocExtra([cls, t2.mod.internString("f")]));
    t2.body.setValueDef(t2.body.result(fg), fg);
    const al = t2.body.appendInst(t2.b.cur, packWord0(OP_ARR_LEN), t2.body.newValue(VK_INST, MTY_NUMBER, -1), t2.params[0], 0);
    t2.body.setValueDef(t2.body.result(al), al);
    const sj = t2.body.appendInst(t2.b.cur, packWord0(OP_STR_JOIN), t2.body.newValue(VK_INST, MTY_NUMBER, -1), 0, t2.body.allocExtra([2, t2.params[0], t2.params[1]]));
    t2.body.setValueDef(t2.body.result(sj), sj);
    t2.b.ret(numConst(t2.b, 0));

    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, fg, factsOf(t2, [REP_VALUE, REP_REF])), true);
    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, fg, factsOf(t2, [REP_REF, REP_REF])), false);
    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, al, factsOf(t2, [REP_VALUE, REP_REF])), true);
    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, al, factsOf(t2, [REP_REF, REP_REF])), false);
    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, sj, factsOf(t2, [REP_REF, REP_VALUE])), true);
    assert.equal(canThrowAfterRepLegalize(VIEW, t2.body, sj, factsOf(t2, [REP_REF, REP_REF])), false);
  });

  /** A loop inside try: tryHead (unwind = handler or not in try) enters the header with br; the body has a hoistable multiply. */
  function tryLoop(headInTry) {
    const t = newFunc(2);
    const { b, body, params } = t;
    const tryHead = b.newBlock();
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    const handler = b.newBlock();
    const exc = body.newValue(3, MTY_NUMBER, handler);
    body.setBlockParams(handler, [exc]);
    b.jump(tryHead);
    b.cur = tryHead;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[1], params[0], BOP_LT), header, exit);
    b.cur = header;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[0], params[1], BOP_LT), loopBody, exit);
    b.cur = loopBody;
    b.emit(OP_TDZ_CHECK, 0, t.mod.internDef("test:m.ts#g"), t.mod.internString("g"));
    b.emit(OP_NUM_BINOP, MTY_NUMBER, params[1], params[1], BOP_MUL);
    b.jump(header);
    b.cur = exit;
    b.ret(params[0]);
    b.cur = handler;
    b.ret(exc);
    for (const blk of headInTry ? [tryHead, header, loopBody] : [header, loopBody]) body.setUnwindBlock(blk, handler);
    return { t, body, tryHead, loopBody, handler };
  }

  it("a new preheader inherits the header's unwindBlock", () => {
    const { t, body, tryHead, loopBody, handler } = tryLoop(true);
    after(t, (bd) => licm(bd, VIEW, () => factsOf(t)));
    const pre = body.blockOrder().find((blk) => blk !== loopBody && body.instsOf(blk).some((i) => body.op(i) === OP_NUM_BINOP));
    assert.ok(pre !== undefined && pre !== tryHead, "hoisted into the newly created preheader");
    assert.equal(body.unwindBlock(pre), handler);
  });

  it("when the predecessor outside the loop is not in the header's try (the try's first block is the loop header) no preheader is created and nothing is hoisted (own/exc-deep)", () => {
    const { t, body, loopBody } = tryLoop(false);
    const before = body.blockOrder().length;
    after(t, (bd) => licm(bd, VIEW, () => factsOf(t)));
    assert.equal(body.blockOrder().length, before);
    assert.ok(body.instsOf(loopBody).some((i) => body.op(i) === OP_NUM_BINOP));
  });
});

describe("m3-licm-bce: a check on the first iteration path is hoisted only within the same try", () => {
  /**
   * `for (i = 0; i < 3; i++) { try { <check>; } catch { return -1 } }`: the header is outside try (unwind -1), the body inside.
   * Iteration 0 certainly enters the body, but a failing check must reach catch: hoisting to the preheader would escape the try.
   */
  function tryBodyLoop(check, limit = 3, inTry = true) {
    const t = newFunc(1);
    const { b, body, mod, params } = t;
    const I = 1;
    b.declareVar(I, MTY_NUMBER);
    b.writeVar(I, b.cur, numConst(b, 0));
    const header = b.newBlock();
    const loopBody = b.newBlock();
    const exit = b.newBlock();
    const handler = b.newBlock();
    const exc = body.newValue(3, MTY_NUMBER, handler);
    body.setBlockParams(handler, [exc]);
    b.jump(header);
    b.cur = header;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), numConst(b, limit), BOP_LT), loopBody, exit);
    b.sealBlock(loopBody);
    b.cur = loopBody;
    if (check === "tdz" || check === "mark") {
      const g = mod.internDef("test:m.ts#g");
      b.emit(OP_TDZ_CHECK, 0, g, mod.internString("g"));
      b.emit(OP_GLOBAL_GET, MTY_UNKNOWN, g, 0);
      if (check === "mark") b.emit(OP_TDZ_MARK, 0, g, 0);
    }
    else b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER);
    b.writeVar(I, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(I), numConst(b, 1), BOP_ADD));
    b.jump(header);
    b.sealBlock(header);
    b.sealBlock(exit);
    b.cur = exit;
    b.ret(b.readVar(I));
    b.cur = handler;
    b.ret(numConst(b, -1));
    if (inTry) body.setUnwindBlock(loopBody, handler);
    else for (const block of body.blockOrder()) if (block !== handler) body.setUnwindBlock(block, handler);
    t.body.flattenAliases();
    return { t, body, handler, loopBody };
  }

  for (const fault of ["preheader", "handler", "wrong global", "missing"]) {
    it(`BC-1 #03: verifyFunc rejects a global read with a bypassed check (${fault})`, () => {
      const { t, body, loopBody, handler } = tryBodyLoop("tdz", 0);
      const [check, read] = body.instsOf(loopBody);
      const verify = () => verifyFunc(t.mod, t.fn, STAGE_OPT);
      assert.deepEqual(verify(), []);
      if (fault === "preheader") body.moveInstToEnd(read, body.entryBlock);
      else if (fault === "handler") body.moveInstToEnd(read, handler);
      else if (fault === "wrong global") body.setA(check, t.mod.internDef("test:m.ts#other"));
      else body.removeInst(check);
      const issues = verify();
      assert.equal(issues.length, 1);
      assert.match(issues[0], /no dominating tdz.check/);
    });
  }

  for (const [check, limit] of [["tdz", 0], ["mark", 3], ["tdz", 3], ["convert", 3], ["convert", 0]]) {
    it(`${check}, i < ${limit}: only a guaranteed first check can precede the loop`, () => {
      const { t, body, loopBody } = tryBodyLoop(check, limit, false);
      after(t, (bd) => licm(bd, VIEW, () => factsOf(t, [REP_VALUE])));
      const ops = (b) => body.instsOf(b).map(i => body.op(i)).filter(op =>
        [OP_TDZ_CHECK, OP_GLOBAL_GET, OP_TDZ_MARK, OP_CONVERT_CHECK].includes(op));
      const expected = check === "convert" ? [OP_CONVERT_CHECK] : [OP_TDZ_CHECK, OP_GLOBAL_GET];
      if (check === "mark") expected.push(OP_TDZ_MARK);
      const moves = limit > 0 && check !== "mark";
      assert.deepEqual(ops(loopBody), moves ? [] : expected);
      assert.deepEqual(ops(body.blockOrder()[0]), moves ? expected : []);
    });
  }

  for (const check of ["tdz", "convert"]) {
    it(`${check === "tdz" ? "tdz.check" : "convert.check"} inside a try in the loop body: not hoisted to a preheader outside the try`, () => {
      const { t, body, handler } = tryBodyLoop(check);
      const code = check === "tdz" ? OP_TDZ_CHECK : OP_CONVERT_CHECK;
      after(t, (bd) => licm(bd, VIEW, () => factsOf(t, [REP_VALUE])));
      const homes = body.blockOrder().filter((blk) => body.instsOf(blk).some((i) => body.op(i) === code));
      assert.equal(homes.length, 1);
      assert.equal(body.unwindBlock(homes[0]), handler, "the check left its try region");
    });
  }
});

describe("m3-thread-guards: a type guard certain to fail on an incoming edge goes to a separate failing block", () => {
  /** `x = p1 < 0 ? undefined : p0` (x declared unknown); in the join block `[strict.eq x, undefined;] return x * 2`. */
  function joinFunc(useFirst, leftValue = (b) => b.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0)) {
    const t = newFunc(2);
    const { b, params } = t;
    const X = 1;
    b.declareVar(X, MTY_UNKNOWN);
    const left = b.newBlock();
    const right = b.newBlock();
    const join = b.newBlock();
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[1], numConst(b, 0), BOP_LT), left, right);
    b.sealBlock(left);
    b.sealBlock(right);
    b.cur = left;
    b.writeVar(X, b.cur, leftValue(b, t));
    b.jump(join);
    b.cur = right;
    b.writeVar(X, b.cur, params[0]);
    b.jump(join);
    b.sealBlock(join);
    b.cur = join;
    const x = b.readVar(X);
    if (useFirst) b.emit(OP_STRICT_EQ, MTY_BOOLEAN, x, b.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, x, numConst(b, 2), BOP_MUL));
    t.body.flattenAliases();
    return t;
  }

  it("BC-1 #02: a checked boolean fails the number guard, an unchecked callback result does not", () => {
    const t = joinFunc(false, (b, { params }) => b.emit(OP_CONVERT_CHECK, MTY_BOOLEAN, params[1], MTY_BOOLEAN));
    after(t, body => assert.equal(threadGuards(body, VIEW, () => factsOf(t)), 1));
  });

  it("BC-1 #02/#04: M1 and M3 require a checked definition, never a void result", () => {
    const t = newFunc(1);
    const { body, b, params } = t;
    const input = params[0];
    const values = [OP_ARR_GET, OP_ELEM_GET, OP_PROP_GET, OP_CALL_CLOSURE, OP_SEND, OP_SEND_TABLE]
      .map(op => b.emit(op, MTY_NUMBER, input, input));
    values.push(b.emit(OP_CONVERT_CHECK, MTY_VOID, input, MTY_VOID));
    const checked = b.emit(OP_CONVERT_CHECK, MTY_NUMBER, values[0], MTY_NUMBER);
    b.ret(checked);
    for (const narrow of [v => checkedNarrow(NO_TYPES, body, v), factsOf(t)]) {
      assert.equal(narrow(checked), true);
      for (const v of values) assert.equal(narrow(v), false, String(body.op(body.valueDef(v))));
    }
  });

  for (const type of [MTY_VOID, MTY_BOOLEAN]) {
    it(`${type === MTY_VOID ? "() => void returning 42" : "unchecked boolean Value"} cannot prove a number guard fails`, () => {
      const t = joinFunc(false, (b, { mod, body }) => {
        const g = mod.internDef("test:m.ts#cb");
        b.emit(OP_TDZ_CHECK, 0, g, mod.internString("cb"));
        const cb = b.emit(OP_GLOBAL_GET, MTY_UNKNOWN, g, 0);
        return b.emit(OP_CALL_CLOSURE, type, cb, body.allocExtra([0]));
      });
      const text = after(t, (body) => assert.equal(threadGuards(body, VIEW, () => factsOf(t)), 0));
      assert.doesNotMatch(text, /unreachable/);
    });
  }

  it("the undefined incoming edge goes to a failing block throwing the same check; the join block's parameter narrows to number", () => {
    const t = joinFunc(false);
    const text = after(t, (body) => {
      assert.equal(threadGuards(body, VIEW, () => factsOf(t)), 1);
      simplifyCfg(body);
    });
    assert.match(text, /convert\.check v\d+, number\n\s+unreachable/, text);
    // the remaining argument (the f64 parameter) reaches the multiply without a Value join
    assert.match(text, /num\.binop \* v0, /, text);
    assert.doesNotMatch(text, /unknown/, text);
  });

  it("no change when the value has another use before the check (strict.eq)", () => {
    const t = joinFunc(true);
    const text = after(t, (body) => assert.equal(threadGuards(body, VIEW, () => factsOf(t)), 0));
    assert.doesNotMatch(text, /unreachable/, text);
  });
});

describe("canThrowAfterRepLegalize and the exception region continuity check of verify", () => {
  it("arithmetic on a Value parameter counts as able to throw, on an f64 parameter not; comparing constants does not", () => {
    const t = newFunc(2);
    const { b, params } = t;
    const onValue = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], params[1], BOP_ADD);
    const onNum = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[1], params[1], BOP_ADD);
    b.ret(onValue);
    const narrow = factsOf(t, [REP_VALUE, REP_F64]);
    const inst = (v) => t.body.valueDef(v);
    assert.equal(canThrowAfterRepLegalize(VIEW, t.body, inst(onValue), narrow), true);
    assert.equal(canThrowAfterRepLegalize(VIEW, t.body, inst(onNum), narrow), false);
  });

  it("arr.new checks initialisers against its allocation type even with a wider result", () => {
    const { b, body, params } = newFunc(1);
    const numbers = 1;
    const types = { getType: t => t === numbers ? { tag: TY_ARRAY, elem: MTY_NUMBER } : undefined };
    const a = b.emit(OP_ARR_NEW, MTY_UNKNOWN, numbers, body.allocExtra([BIRTH_REGISTER_ZCT, 1, params[0]]));
    b.ret(a);
    assert.equal(canThrowAfterRepLegalize({ types }, body, body.valueDef(a), () => false), true);
  });

  it("a block whose predecessor and successor are in one try but has no unwindBlock and holds a throwing instruction: error", () => {
    const t = newFunc(1);
    const { b, body, params } = t;
    const a = b.newBlock();
    const mid = b.newBlock();
    const c = b.newBlock();
    const handler = b.newBlock();
    body.setBlockParams(handler, [body.newValue(3, MTY_NUMBER, handler)]);
    b.jump(a);
    b.cur = a;
    b.jump(mid);
    b.cur = mid;
    b.emit(OP_CONVERT_CHECK, MTY_NUMBER, params[0], MTY_NUMBER);
    b.jump(c);
    b.cur = c;
    b.ret(params[0]);
    b.cur = handler;
    b.ret(params[0]);
    body.setUnwindBlock(a, handler);
    body.setUnwindBlock(c, handler);
    t.body.flattenAliases();
    assert.match(verifyFunc(t.mod, t.fn, STAGE_OPT).join("\n"), /can throw but the block has no unwindBlock/);
    body.setUnwindBlock(mid, handler);
    assert.deepEqual(verifyFunc(t.mod, t.fn, STAGE_OPT), []);
  });
});

describe("release pipeline (HIR of the real checker)", () => {
  it("dispatches initialized imported numeric labels in release", async () => {
    const out = await compileSource(`import { A, B, S, T } from "./keys.js";
export function f(k: number) { switch(k) { case A: return 4; case B: return 5; default: return 6; } }
export function g(k: string) { switch(k) { case T: return 4; default: return 5; case S: return 6; case T: return 7; } }`,
      {}, { "keys.ts": `enum E { First = 1 } export const A = E.First, B = 2, S = "x", T = "a", Bool = false, Big = 18446744073709551616n;
let Mutable = 1; export function bump() { return ++Mutable; }` });
    const keys = out.hirModules.get("demo:keys.ts");
    const kinds = new Map();
    for (let i = 0; i < keys.declCount; i++) {
      const { name, literalInit } = keys.getDecl(i);
      kinds.set(name, literalInit && keys.kindOf(literalInit));
    }
    assert.equal(kinds.get("A"), HK_LIT_NUM);
    assert.equal(kinds.get("S"), HK_LIT_STR);
    assert.equal(kinds.get("Bool"), HK_LIT_BOOL);
    assert.equal(kinds.get("Big"), HK_LIT_BIGINT);
    assert.equal(kinds.get("Mutable"), 0);
    const view = programViewOf(out.program, out.std?.index.lang, out.hirModules, out.std?.index.lib);
    const mods = [...out.hirModules.values()].map((seg) => lowerModuleMir1(seg, view));
    const dev = mods.find(m => m.moduleKey === "demo:main.ts");
    const devFn = dev.funcs.find(fn => dev.def(fn.defIdx).endsWith("#f"));
    assert.match(printFunc(dev, devFn), /global.get.*#A/);
    assert.doesNotMatch(printFunc(dev, devFn), /switch v/);
    const release = runReleasePasses(view, mods);
    const main = release.modules.find(m => m.mir1.moduleKey === "demo:main.ts");
    const fn = main.instances.find(i => i.defKey.endsWith("#f"));
    assert.match(printFunc(main.mir1, fn.func), /switch v/);
    assert.doesNotMatch(printFunc(main.mir1, fn.func), /global.get|strict.eq/);
    const strings = main.instances.find(i => i.defKey.endsWith("#g"));
    // two string labels: the imported constants become the labels of a strict-equality chain (switch-dispatch.ts; from four
    // labels on the header hash dispatches, mir-string-dispatch.test.mjs)
    const text = printFunc(main.mir1, strings.func);
    assert.match(text, /const\.str "a"/);
    assert.match(text, /const\.str "x"/);
    assert.doesNotMatch(text, /global.get|str\.cmp/);
  });

  it("keeps imported case reads ordered when a cycle enters the switch before initialization", async () => {
    const out = await compileSource(`import { f } from "./dispatch.js";
export const A = 1, observed = f(1), B = 2;`, {}, { "dispatch.ts": `import { A, B } from "./main.js";
export function f(k: number) { switch(k) { case A: return 1; case B: return 2; default: return 0; } }` });
    const view = programViewOf(out.program, undefined, out.hirModules, out.std?.index.lib);
    // f stays a call from main's <module_init>: dispatch.ts may be entered early, f keeps its checks and its strict.eq chain
    const release = runReleasePasses(view, [...out.hirModules.values()].map((seg) => lowerModuleMir1(seg, view)), { disabled: NO_INLINE });
    const mod = release.modules.find(m => m.mir1.moduleKey === "demo:dispatch.ts");
    const fn = mod.instances.find(i => i.defKey.endsWith("#f"));
    const text = printFunc(mod.mir1, fn.func);
    assert.match(text, /tdz.check/);
    assert.match(text, /strict.eq/);
    assert.doesNotMatch(text, /switch v/);
    // f inlined into main's <module_init>: the copied reads of B keep their tdz.check there (F_TDZ_EARLY no longer applies)
    const inlined = runReleasePasses(view, [...out.hirModules.values()].map((seg) => lowerModuleMir1(seg, view)));
    const main = inlined.modules.find(m => m.mir1.moduleKey === "demo:main.ts");
    const init = printFunc(main.mir1, main.instances.find(i => i.func.kind === FK_INIT).func);
    assert.match(init, /tdz.check @"demo:main.ts#B"/, init);
  });

  const SRC = `
class Shape {
  area(): number { return 0; }
  get label(): string { return "shape"; }
  name(): string { return "s"; }
}
class Sq extends Shape {
  constructor(private s: number) { super(); }
  override area(): number { return this.s * this.s; }
}
class Big extends Sq {}
function total(xs: Shape[]): number {
  let t = 0;
  for (const x of xs) t += x.area();
  return t;
}
function sq(q: Sq): number { return q.area(); }
function lab(x: Shape): string { return x.label + x.name(); }
function nameOf(x: Shape): () => string { return x.name; }
console.log(total([new Shape(), new Sq(2), new Big(3)]), sq(new Big(1)), lab(new Sq(1)), nameOf(new Shape()) === nameOf(new Big(2)));
`;

  async function build(options) {
    const out = await compileSource(SRC, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], options);
    const text = (suffix) => {
      const inst = r.modules[0].instances.find((i) => i.defKey.endsWith(suffix));
      return printFunc(mod, inst.func);
    };
    return { r, text };
  }

  it("m2-solve-tfa + m3-specialize-access: a method / getter with one implementation in the subtree is called directly, method values take static closures, overridden ones keep dispatch", async () => {
    // look only at specialization: later inlining turned off (inlining would copy in the bodies of these direct calls, see the next case)
    const { r, text } = await build({ disabled: NO_INLINE });
    // Shape.area is overridden in Sq: calls through Shape stay dispatched; the Sq subtree (Sq, Big) has only Sq.area
    assert.match(text("#total"), /send\.table v\d+, "area"/);
    assert.match(text("#sq"), /call @"demo:main\.ts#Sq\.area", v0/);
    assert.match(text("#lab"), /call @"demo:main\.ts#Shape\.get\$label", v0/);
    assert.match(text("#lab"), /call @"demo:main\.ts#Shape\.name", v0/);
    assert.match(text("#nameOf"), /closure\.static @"demo:main\.ts#Shape\.name"/);
    assert.ok(r.stats.get("m3-specialize-access").rewrites >= 4);
    // with inlining on, directly called methods (including this) inline as usual: only field reads are left in sq
    const inlined = await build();
    assert.doesNotMatch(inlined.text("#sq"), /call @"demo:main\.ts#Sq\.area"/);
    assert.match(inlined.text("#sq"), /field\.get v0, @"demo:main\.ts#Sq", "s"/);
  });

  it("SROA sees the lowered element and length reads of a user array", async () => {
    const out = await compileSource("export function f(a: number, b: number) { return [a, b][1]!; }", { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    // Ordinary .length binds to a std call. Exercise the generic MIR prop.get path
    // alongside the element access emitted by M1, both consuming the same literal.
    const body = mod.funcs.find(fn => mod.def(fn.defIdx).endsWith("#f")).body;
    const [block] = body.blockOrder();
    const insts = [...body.instsOf(block)];
    assert.ok(insts.some(i => body.op(i) === OP_ELEM_GET));
    const array = body.result(insts.find(i => body.op(i) === OP_ARR_NEW));
    const length = body.emitValue(block, packWord0(OP_PROP_GET), MTY_NUMBER, array, mod.internString("length"));
    const sum = body.emitValue(block, packWord0(OP_NUM_BINOP, BOP_ADD), MTY_NUMBER, body.termVal(block), length);
    body.setTermVal(block, sum);
    const result = runReleasePasses(view, [mod]);
    const fn = result.modules[0].instances.find(i => i.defKey.endsWith("#f")).func;
    assert.ok(result.stats.get("m3-sroa-array").rewrites > 0, printFunc(mod, fn));
    assert.doesNotMatch(printFunc(mod, fn), /arr\.(new|get|len)/);
  });

  it("m3-stack-reuse: a new C used only for field reads and writes after constructor inlining goes on the stack; escaping ones (stored, returned, captured, block argument, self-reference) stay on the heap", async () => {
    const src = `
class P { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
class L { next: L | null = null; id: number; constructor(id: number) { this.id = id; } }
let keep: P | null = null;
export function local(n: number): number { let s = 0; for (let i = 0; i < n; i++) { const p = new P(i, 2); s += p.x * p.y; } return s; }
export function stored(n: number): number { const p = new P(n, 1); keep = p; return p.x; }
export function returned(n: number): P { return new P(n, n); }
export function captured(n: number): () => number { const p = new P(n, 1); return () => p.x; }
export function carried(n: number): number { let prev = new L(0); for (let i = 1; i < n; i++) { const c = new L(i); c.next = prev; prev = c; } return prev.id; }
export function selfRef(): boolean { const l = new L(1); l.next = l; return l.next === l; }
export function holder(): number { const h = new L(1); h.next = new L(2); return h.next.id; }
console.log(local(3), stored(1), returned(2).y, captured(3)(), carried(4), selfRef(), holder());
`;
    const out = await compileSource(src, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const run = (options) => {
      const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
      const r = runReleasePasses(view, [mod], options);
      return { r, text: (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func) };
    };
    const optimized = run();
    for (const fn of ["#local", "#captured"])
      assert.doesNotMatch(optimized.text(fn), /alloc\.stack|class\.new|field\.(get|set)/);
    for (const fn of ["#stored", "#returned", "#carried", "#selfRef"])
      assert.match(optimized.text(fn), /class\.new/);
    // Exercise stack placement independently of earlier scalar replacement.
    const disabled = new Set(["m3-sroa-object", "m3-drill-captures"]);
    const { r, text } = run({ disabled });
    assert.match(text("#local"), /alloc\.stack @"demo:main\.ts#P", 3/);
    assert.doesNotMatch(text("#local"), /class\.new|call @"demo:main\.ts#P\.constructor"/);
    // the field.set into the stack object carries no F_RT_COUNTS (rule A)
    assert.doesNotMatch(text("#local"), /!rtcounts/);
    for (const name of ["#stored", "#returned", "#captured", "#carried", "#selfRef"]) {
      assert.doesNotMatch(text(name), /alloc\.stack/, name);
      assert.match(text(name), /class\.new/, name);
    }
    // the holder is on the stack; the heap object stored in its slot stays a heap allocation
    assert.match(text("#holder"), /alloc\.stack @"demo:main\.ts#L"/);
    assert.match(text("#holder"), /class\.new @"demo:main\.ts#L"/);
    assert.ok(r.stats.get("m3-stack-reuse").rewrites >= 2);
    const off = run({ disabled: new Set([...disabled, "m3-stack-reuse"]) });
    assert.doesNotMatch(off.text("#local"), /alloc\.stack/);
    assert.match(off.text("#local"), /class\.new @"demo:main\.ts#P"/);
  });

  it("P4 applies to an inlined field return only when the slot is guaranteed initialized", async () => {
    const out = await compileSource(`
class Ready { label: string; constructor(s: string) { this.label = s; } }
let escaped: unknown;
class Base { constructor() { escaped = this; } }
class Late extends Base { label: string; constructor() { super(); this.label = "late"; } }
function readyLabel(x: Ready): string { return x.label; }
function lateLabel(x: Late): string { return x.label; }
export function ready(x: Ready): string { return readyLabel(x); }
export function late(x: Late): string { return lateLabel(x); }
console.log(ready(new Ready("ok")), late(new Late()), escaped !== undefined);
`, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod]);
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    assert.match(text("#ready"), /rep\.unbox v\d+, _ !proven/);
    assert.match(text("#late"), /rep\.unbox v\d+, _ !checked/);
  });

  it("P4: unboxes of narrow stored field reads need no check (PROOF_FIELD); possibly uninitialized / deletable / subclass-retyped fields are still checked", async () => {
    const src = `
class P { label: string; next: P | null; constructor(label: string) { this.label = label; this.next = null; } }
class Q { tag?: string; }
class R extends P { extra: string; constructor() { super("r"); this.extra = "x"; } }
let leaked: unknown;
class LeakyBase { constructor() { leaked = this; } }
class LeakyDerived extends LeakyBase { extra: string; constructor() { super(); this.extra = "x"; } }
export function narrow(p: P, r: R): string { return p.label + r.extra; }
export function optional(q: Q, ld: LeakyDerived): string { return (q.tag ?? "") + ld.extra; }
console.log(narrow(new P("a"), new R()), optional(new Q(), new LeakyDerived()), leaked !== undefined);
`;
    const out = await compileSource(src, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: NO_INLINE });
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    assert.match(text("#narrow"), /rep\.unbox v\d+, _ !proven/);
    assert.doesNotMatch(text("#narrow"), /!checked/);
    assert.doesNotMatch(text("#optional"), /!proven/);
    assert.ok(view.classInfo("demo:main.ts#P").fields.find((f) => f.name === "label").narrowStorage);
    // Clean base ctor + definite init gives derived own fields narrowStorage
    assert.ok(view.classInfo("demo:main.ts#R").fields.find((f) => f.name === "extra").narrowStorage);
    // a base constructor whose `this` escapes may observe the derived field before it is written
    assert.ok(!view.classInfo("demo:main.ts#LeakyDerived").fields.find((f) => f.name === "extra").narrowStorage);
  });

  it("P4: a store into a narrow slot carries a check unless the value is a pointer or comes from such a slot, and the certificate rejects a bare one", async () => {
    const src = `
class P { label: string; constructor(label: string) { this.label = label; } }
export function element(p: P, t: readonly [string]): void { p.label = t[0]; }
export function property(p: P, o: { label: string }): void { p.label = o.label; }
export function argument(p: P, s: string): void { p.label = s; }
export function copied(p: P, from: P): void { p.label = from.label; }
const p = new P("a"); element(p, ["b"]); property(p, { label: "c" }); argument(p, "d"); copied(p, new P("e")); console.log(p.label);
`;
    const out = await compileSource(src, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: NO_INLINE });
    const instance = (suffix) => r.modules[0].instances.find((i) => i.defKey.endsWith(suffix));
    const text = (suffix) => printFunc(mod, instance(suffix).func);
    assert.match(text("#element"), /convert\.check/);
    assert.match(text("#property"), /convert\.check/);
    assert.doesNotMatch(text("#argument"), /convert\.check|!checked/);
    assert.doesNotMatch(text("#copied"), /convert\.check|!checked/);
    // take the check away: the store then holds what the element read returned
    const { func } = instance("#element"), { body } = func;
    assert.deepEqual(certifyFunc(mod, func, view.types, certOraclesOf(view)), []);
    const insts = body.blockOrder().flatMap((b) => body.instsOf(b));
    const read = insts.find((i) => body.op(i) === OP_ARR_GET), store = insts.find((i) => body.op(i) === OP_FIELD_SET);
    const box = body.fixOperand(store, 2), check = body.a(body.valueDef(box));
    body.setValueRep(body.result(read), REP_VALUE);
    for (const v of [box, check]) { body.removeInst(body.valueDef(v)); body.makeAlias(v, body.result(read)); }
    body.flattenAliases();
    assert.deepEqual(verifyFunc(mod, func, STAGE_INSTANCE), []);
    assert.match(certifyFunc(mod, func, view.types, certOraclesOf(view)).join("\n"), /unchecked value for the narrow field label/);
    assert.throws(() => assertCertified(mod, [func], view.types, "test", certOraclesOf(view)), /unchecked value for the narrow field label/);
  });

  it("no rewrite when the implementation is only in a subclass (source of parameter bivariance); taking a method as value checks the receiver first", async () => {
    const src = `
class Animal { name(): string { return "a"; } }
class Dog extends Animal { bark = 1; }
class Cat extends Animal {}
abstract class Handler { abstract handle(a: Animal): number; abstract kind(): string; }
class DogHandler extends Handler {
  override handle(d: Dog): number { return d.bark; }
  override kind(): string { return "dog"; }
}
class Holder { constructor(public h: DogHandler) {} }
function run(h: Handler, a: Animal): number { return h.handle(a); }
function runClosed(h: Handler, a: Animal): number { return h.handle(a); }
function viaSub(h: DogHandler, d: Dog): number { return h.handle(d); }
function getName(a: Animal): () => string { return a.name; }
const runRef = run;
console.log(viaSub(new DogHandler(), new Dog()), runRef(new DogHandler(), new Dog()), runClosed(new DogHandler(), new Dog()), getName(new Cat()) === getName(new Dog()), new Holder(new DogHandler()).h.kind());
`;
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: NO_INLINE });
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    // DogHandler itself resolves to the implementation and the argument is statically Dog: direct call, no check inserted
    assert.match(text("#viaSub"), /call @"demo:main\.ts#DogHandler\.handle", v0, v1/);
    assert.deepEqual(argumentChecks(text("#viaSub")), [], text("#viaSub"));
    // the case: Handler has only one implementation DogHandler, but Handler itself cannot resolve to it (abstract, parameter still bivariant): with class hierarchy alone it stays dispatched
    // (run is taken as a function value, parameters are not narrowed)
    assert.match(text("#run"), /send\.table v\d+, "handle"/);
    // type flow proves h is exactly DogHandler (runClosed is only called directly): direct call, and the bivariant argument is still checked as Dog
    assert.match(text("#runClosed"), /convert\.check v1, t\d+[^\n]*\n[^\n]*call @"demo:main\.ts#DogHandler\.handle", v0, v\d+/);
    // method value: the receiver is checked first; with a parameter of reference representation (the direct entry checked Animal) the check always passes and m3-gvn-fold removes it
    assert.match(text("#getName"), /closure\.static @"demo:main\.ts#Animal\.name"/);
    const kept = runReleasePasses(view, [lowerModuleMir1(out.hirModules.get("demo:main.ts"), view)], { disabled: new Set([...NO_INLINE, "m3-gvn-fold"]) });
    const getName = kept.modules[0].instances.find((i) => i.defKey.endsWith("#getName"));
    assert.match(printFunc(getName.module, getName.func), /convert\.check v0, t\d+[^\n]*\n[^\n]*closure\.static @"demo:main\.ts#Animal\.name"/);
  });

  it("type flow (m2-extract-summary + m2-solve-tfa): devirtualizes receivers of return values, enclosing function parameters, local new and block parameters; functions taken as values are not narrowed", async () => {
    const src = `
abstract class Expr { abstract ev(): number; }
class Num extends Expr { constructor(public v: number) { super(); } ev(): number { return this.v; } }
class Neg extends Expr { constructor(public x: Expr) { super(); } ev(): number { return -this.x.ev(); } }
function mk(v: number): Expr { return new Num(v); }
export function external(n: Expr): number { return n.ev(); }
function twice(n: Expr): number { return n.ev() * 2; }
function local(): number { const n: Expr = new Neg(new Num(1)); return n.ev(); }
function phi(c: boolean): number { let n: Expr = new Num(1); if (c) n = new Num(2); return n.ev(); }
function mixed(c: boolean): number { const n: Expr = c ? new Num(1) : new Neg(new Num(2)); return n.ev(); }
function escaped(n: Expr): number { return n.ev(); }
const f = escaped;
class Fac { static run(n: Expr): number { return n.ev(); } }
const K = Fac;
console.log(external(mk(4)), twice(mk(3)), local(), phi(true), mixed(false), f(new Num(4)), escaped(new Neg(new Num(5))), Fac.run(new Num(6)), K.run(new Neg(new Num(7))));
`;
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: NO_INLINE });
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    assert.match(text("#external"), /send\.table v\d+, "ev"/);
    assert.match(text("#twice"), /call @"demo:main\.ts#Num\.ev", v0/);
    assert.match(text("#local"), /call @"demo:main\.ts#Neg\.ev"/);
    assert.match(text("#phi"), /call @"demo:main\.ts#Num\.ev"/);
    // two classes, two implementations: dispatch kept; the functions taken as values and the receivers read from fields are all TOP
    assert.match(text("#mixed"), /send\.table v\d+, "ev"/);
    assert.match(text("#escaped"), /send\.table v\d+, "ev"/);
    assert.match(text("#Neg.ev"), /send\.table v\d+, "ev"/);
    // static methods can be dispatched by name through the class object (K.run), parameters are not narrowed
    assert.match(text("#Fac.@static.run"), /send\.table v\d+, "ev"/);
    // twice (return value → parameter of the enclosing function) and phi (block parameter) only type flow can prove; local's receiver is in SSA directly the class.new value (static type Neg)
    assert.ok(r.tfa.flowRewrites >= 2, JSON.stringify(r.tfa));
    assert.ok(r.tfa.narrowedParams >= 1 && r.tfa.narrowedReturns >= 1, JSON.stringify(r.tfa));
  });

  it("M2 fieldIntRange: a hidden Float64 field takes the union of all field.set ranges; none for fields written non-integers or visible (writable by name / reflection)", async () => {
    const fe = await compileSource(`
      export class Hidden {
        #h = 0x6a09e667;
        step(x: number): number { this.#h = (this.#h + x) >>> 0; return this.#h; }
      }
      export class Halved {
        #n = 1;
        half(): number { this.#n = this.#n / 2; return this.#n; }
      }
      export class Visible {
        n = 1;
        bump(): number { this.n = (this.n + 1) | 0; return this.n; }
      }
      const h = new Hidden(); const q = new Halved(); const v = new Visible();
      console.log(h.step(3), q.half(), v.bump());
    `, { stdClosure: true });
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std?.index.lib);
    const mods = [...fe.hirModules.values()].map((m) => lowerModuleMir1(m, view));
    const summaries = mods.map(extractSummary);
    const plan = solveTfa(view, summaries);
    const field = (cls, hidden) => view.classInfo(`demo:main.ts#${cls}`).fields.find((f) => f.hidden === hidden).name;
    assert.deepEqual(plan.fieldIntRange("demo:main.ts#Hidden", field("Hidden", true)), { lo: 0, hi: 2 ** 32 - 1 });
    assert.equal(plan.fieldIntRange("demo:main.ts#Halved", field("Halved", true)), undefined);
    assert.equal(plan.fieldIntRange("demo:main.ts#Visible", field("Visible", false)), undefined);

    // Unknown receivers invalidate all matching slots regardless of the number of writes.
    const writes = ["other", field("Hidden", true), "other"].map(name => ({ cls: undefined, name, range: undefined }));
    let scans = 0;
    const unknown = solveTfa({ ...view, allClasses() { scans++; return view.allClasses(); } },
      summaries.map(m => ({ ...m, funcs: m.funcs.map(f => ({ ...f, fieldWrites: [...f.fieldWrites, ...writes] })) })));
    assert.equal(unknown.fieldIntRange("demo:main.ts#Hidden", field("Hidden", true)), undefined);
    assert.equal(scans, 1);
  });

  it("--opt-bisect-limit: numbers apply one by one; limit 0 does nothing, limit = total equals unlimited; turning passes off by name", async () => {
    const lines = [];
    const all = await build({ trace: (l) => lines.push(l) });
    assert.equal(all.r.applications, lines.length);
    assert.match(lines[0], /^BISECT: running pass \(1\) m3-specialize-access on /);
    assert.equal(all.r.applications % (RELEASE_PASSES.length - MANDATORY_PASSES.length), 0);
    assert.ok(!lines.some((l) => MANDATORY_PASSES.some((m) => l.includes(` ${m} `))));
    const none = await build({ optBisectLimit: 0 });
    // The mandatory lowerStaticAccess step is a named pass with statistics, outside the bisection numbering
    for (const [name, s] of none.r.stats) assert.equal(s.applied > 0, MANDATORY_PASSES.includes(name), name);
    assert.match(none.text("#sq"), /send\.table v\d+, "area"/);
    const full = await build({ optBisectLimit: all.r.applications });
    assert.equal(full.text("#sq"), all.text("#sq"));
    const off = await build({ disabled: new Set(["m3-specialize-access", "m3-inline-small"]) });
    assert.equal(off.r.stats.get("m3-specialize-access").applied, 0);
    assert.equal(off.r.stats.get("m3-inline-small").applied, 0);
    assert.ok(!RELEASE_PASSES.includes("m3-specialize-access-post-inline"));
    assert.match(off.text("#sq"), /send\.table v\d+, "area"/);
    await assert.rejects(build({ disabled: new Set(["m3-nope"]) }), /unknown release pass "m3-nope"/);
    await assert.rejects(build({ disabled: new Set(["m3-lower-static-access"]) }), /is mandatory/);
  });

  it("m3-string-builder: a loop string only accumulated with += becomes a buffer; unchanged when read in the loop, captured, break, inside try, or concatenated before the exit", async () => {
    const src = readFileSync(join(FIXTURES, "..", "..", "..", "..", "..", "tests", "trace", "own", "string-builder-loop.ts"), "utf8") + `
      export function branches(n: number): string {
        let s = "";
        for (let i = 0; i < n; i++) {
          if (i % 2) s += "甲";
          else s += "b";
        }
        return s;
      }
      export function sometimes(n: number): string {
        let s = "";
        for (let i = 0; i < n; i++) if (i % 2 === 0) s += "a";
        return s;
      }
      export function seeded(a: [string], n: number): string {
        let s = a[0];
        for (let i = 0; i < n; i++) s += "界";
        return s;
      }
      export function skipped(a: [string], n: number): unknown {
        let s = a[0];
        for (let i = 0; i < n; i++) if (i % 2) s += "界";
        return s;
      }
    `;
    const out = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: new Set(["m3-inline-hof", "m3-inline-small"]) });
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    for (const f of ["#basic", "#twice", "#wide", "#throwsOut", "#sometimes", "#branches"]) {
      assert.match(text(f), /intrinsic strbuf\.new/, f);
      assert.doesNotMatch(text(f), /str\.concat/, f);
    }
    for (const f of ["#seeded", "#skipped"]) {
      const { body } = r.modules[0].instances.find(i => i.defKey.endsWith(f)).func;
      const [loop] = computeLoops(body);
      const blocks = id => body.blockOrder().filter(b => body.instsOf(b).some(i => body.op(i) === OP_INTRINSIC && body.a(i) === id));
      const start = blocks(IN_STRBUF_NEW), finish = blocks(IN_STRBUF_STRING);
      assert.equal(start.length, 1, f);
      assert.equal(finish.length, 1, f);
      assert.ok(loop.blocks.has(start[0]) && !loop.blocks.has(finish[0]), f);
      assert.ok(body.blockOrder().some(b => body.instsOf(b).some(i => body.op(i) === OP_NULLISH_TEST) &&
        body.edges(b)[1]?.target === finish[0]), "an empty buffer bypasses materialization");
      assert.match(text(f), /intrinsic strbuf\.append/, f);
      assert.doesNotMatch(text(f), /str\.concat/, f);
    }
    // nesting: the inner row is rewritten; the right side of the outer out += row + "|" is another concatenation whose left operand is still out, rewritten too
    assert.equal((text("#nested").match(/intrinsic strbuf\.new/g) ?? []).length, 2);
    for (const f of ["#readInside", "#captured", "#withBreak", "#inTry", "#sepFirst"]) assert.doesNotMatch(text(f), /strbuf/, f);
    assert.ok(r.stats.get("m3-string-builder").rewrites >= 6);
  });

  it("m3-string-builder leaves a loop alone when an inner loop can repeat the append", async () => {
    const src = readFileSync(join(FIXTURES, "../../../../../tests/trace/own/visible-rewrites/string-retry.ts"), "utf8");
    const out = await compileSource(src, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const r = runReleasePasses(view, [mod], { disabled: new Set(["m3-inline-hof", "m3-inline-small"]) });
    const text = (suffix) => printFunc(mod, r.modules[0].instances.find((i) => i.defKey.endsWith(suffix)).func);
    for (const f of ["#choose", "#twoSteps", "#until"]) assert.doesNotMatch(text(f), /strbuf/, f);
    // #choose appends in a block that is the whole inner loop: it is its own successor.
    const { body } = r.modules[0].instances.find((i) => i.defKey.endsWith("#choose")).func;
    const own = Array.from({ length: body.blockCount }, (_, b) => b).filter((b) => body.edges(b).some((e) => e.target === b));
    assert.ok(own.some((b) => [...body.instsOf(b)].some((i) => body.op(i) === OP_STR_CONCAT)), text("#choose"));
    assert.match(text("#afterRetry"), /intrinsic strbuf\.append/); // the inner loop does not hold the append
  });

  it("a void function keeps an entry without a result exactly when no return of its body can carry a value", async () => {
    const src = readFileSync(join(FIXTURES, "../../../../../tests/trace/own/visible-rewrites/void-returns.ts"), "utf8");
    const out = await compileSource(src, { stdClosure: true });
    const base = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), base);
    const nothing = returnsNothing(base, [mod]);
    const names = [...nothing].map((k) => k.slice(k.indexOf("#") + 1));
    for (const f of ["dropped", "bareFinally", "loop"]) assert.ok(names.includes(f), f);
    for (const f of ["relay", "twice", "bare", "withFinally", "nested", "caught", "even", "odd"]) assert.ok(!names.includes(f), f);
    // dev knows no other body: every void function may return a value
    const key = (f) => "demo:main.ts#" + f;
    assert.equal(calleeSig(base, key("dropped")).ret, REP_VALUE);
    const closed = overrideProgramView(base, { returnsNothing: (k) => nothing.has(k) });
    assert.equal(calleeSig(closed, key("dropped")).ret, REP_VOID);
    assert.equal(calleeSig(closed, key("relay")).ret, REP_VALUE);
  });

  it("samples of test/fixtures/checker pass verification after every pass of the release pipeline, two results byte-identical", async () => {
    for (const name of ["arith", "control", "class", "forof", "generic-class", "optchain"]) {
      const src = readFileSync(join(FIXTURES, `${name}.ts`), "utf8");
      const once = async () => {
        const out = await compileSource(src, ({ stdClosure: true }));
        const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
        const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
        const r = runReleasePasses(view, [mod]);
        return r.modules[0].instances.map((i) => printFunc(mod, i.func)).join("\n");
      };
      assert.equal(await once(), await once(), name);
    }
  });

  it("frozenConstArrays excludes entryExport array globals", async () => {
    const { frozenConstArrays } = await import("../src/mir/facts/m2-frozen-globals.ts");
    const out = await compileSource(
      "export const openArr = [1, 2] as const;\nconst closedArr = [3, 4] as const;\nexport function sum(): number { return openArr[0] + closedArr[0]; }\n",
      { stdClosure: true },
    );
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const frozen = frozenConstArrays(view, [mod]);
    assert.equal(frozen.has("demo:main.ts#openArr"), false);
    assert.equal(frozen.has("demo:main.ts#closedArr"), true);
  });

  it("trial / shape & capture specialization clone localSlots and params independently", async () => {
    const { instantiateDefault, trial } = await import("../src/mir/optimization/m3-instantiate.ts");
    const bigSum = Array.from({ length: 30 }, () => "o.x").join(" + ");
    const src = [
      "export function makeReader(o: { x: number }): () => number {",
      "  return () => { let s = 0; try { s = o.x; } catch { s = 1; } return s + 1; };",
      "}",
      `export function read(o: { x: number }): number { let s = 0; try { s = ${bigSum}; } catch { s = 1; } return s; }`,
      "export function callers(): number {",
      "  const o2 = { x: 20, y: 30 };",
      "  const a = makeReader({ x: 10 });",
      "  const b = makeReader(o2);",
      "  return a() + b() + read({ x: 5 }) + read(o2);",
      "}",
    ].join("\n");
    const out = await compileSource(src, { stdClosure: true });
    const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const plan = solveTfa(view, [extractSummary(mod, view)]);
    const fn = mod.funcs.find((f) => mod.def(f.defIdx).endsWith("#read"));
    const inst = instantiateDefault(view, mod, { ...fn, localSlots: [MTY_NUMBER] });
    const origSlots = inst.func.localSlots.slice();
    const origParams = inst.func.params.slice();
    trial(view, plan, inst);
    trial(view, plan, inst, {
      base: inst.defKey,
      param: 0,
      flow: { nullish: false, open: false, objects: [["x"]] },
    });
    assert.deepEqual(inst.func.localSlots, origSlots);
    assert.deepEqual(inst.func.params, origParams);

    const rel = runReleasePasses(view, [mod]);
    const insts = rel.modules[0].instances;
    assert.ok(insts.some((i) => i.defKey.includes("@shape:")), "expected specialized @shape: instance");
    assert.ok(insts.some((i) => i.defKey.includes("@capture:")), "expected specialized @capture: instance");
    assert.equal(new Set(insts.map((i) => i.func.localSlots)).size, insts.length);
    assert.equal(new Set(insts.map((i) => i.func.params)).size, insts.length);
  });

  it("threadGuards refuses to merge branch checks with distinct trap sites", () => {
    const build = (siteA, siteB) => {
      const t = newFunc(2);
      const { b, params } = t;
      const X = 1;
      b.declareVar(X, MTY_UNKNOWN);
      const tBlk = b.newBlock(), fBlk = b.newBlock(), join = b.newBlock(), left = b.newBlock(), right = b.newBlock();
      const flag = b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[0], numConst(b, 0), BOP_LT);
      const choose = b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[1], numConst(b, 0), BOP_LT);
      b.br(choose, tBlk, fBlk);
      b.sealBlock(tBlk); b.sealBlock(fBlk);
      b.cur = tBlk;
      b.writeVar(X, b.cur, b.emit(OP_CONVERT_WIDEN, MTY_UNKNOWN, numConst(b, 1), MTY_UNKNOWN));
      b.jump(join);
      b.cur = fBlk;
      b.writeVar(X, b.cur, b.emit(OP_CONVERT_WIDEN, MTY_UNKNOWN, b.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0), MTY_UNKNOWN));
      b.jump(join);
      b.sealBlock(join);
      b.cur = join;
      const p = b.readVar(X);
      b.br(flag, left, right);
      b.sealBlock(left); b.sealBlock(right);
      b.cur = left;
      b.site = siteA;
      b.ret(b.emit(OP_CONVERT_CHECK, MTY_NUMBER, p, MTY_NUMBER));
      b.cur = right;
      b.site = siteB;
      b.ret(b.emit(OP_CONVERT_CHECK, MTY_NUMBER, p, MTY_NUMBER));
      t.body.flattenAliases();
      return threadGuards(t.body, VIEW, () => factsOf(t));
    };
    assert.equal(build(100, 100), 1, "matching check sites thread onto the failing incoming edge");
    assert.equal(build(100, 200), 0, "distinct check sites must not merge into a misattributed single trap site");
  });
});
