import assert from "node:assert/strict";
import { test } from "node:test";
import { targetFacts } from "../src/util/target.ts";
import { numericSemantics } from "../src/util/numeric-semantics.ts";
import { programViewOf, overrideProgramView } from "../src/mir/ir/program-view.ts";
import { splitF64 } from "../src/hir/tree/ops.ts";
import { BOP_EQ, BOP_LT, BOP_NE } from "../src/hir/schema.ts";
import { MirBody, MirModule } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { gvnFold } from "../src/mir/optimization/m3-gvn-fold.ts";
import { dispatchInitializedCases } from "../src/mir/optimization/m3-simplify-cfg.ts";
import {
  MTY_BOOLEAN, MTY_NUMBER, MTY_STRING, MTY_UNDEFINED, OP_CONST_BOOL, OP_CONST_NUM,
  OP_NUM_CMP, OP_GLOBAL_GET, OP_REP_BOX, OP_STRICT_EQ, REP_F64, REP_VALUE, MTY_UNKNOWN, T_SWITCH, VK_PARAM,
} from "../src/mir/ir/ops.ts";

const types = { getType: () => undefined };
const embedded = { types, target: targetFacts(32) };
const wide = { types, target: targetFacts(64) };
const x = 2 ** 24;

function builder() {
  const b = new MirBuilder(new MirBody(), MTY_UNDEFINED);
  b.newEntryBlock();
  return b;
}

function literal(b, n) {
  const { lo, hi } = splitF64(n);
  return b.emit(OP_CONST_NUM, MTY_NUMBER, lo, hi);
}

function comparison(view, op, sub, lhs, rhs, proven = true) {
  const b = builder(), body = b.body;
  const [l, r] = lhs === undefined ? Array(2).fill(body.newValue(VK_PARAM, MTY_STRING, 0))
    : [literal(b, lhs), literal(b, rhs)];
  const result = b.emit(op, MTY_BOOLEAN, l, r, sub);
  b.ret(result);
  gvnFold(body, view, () => proven);
  const i = body.valueDef(result);
  return body.op(i) === OP_CONST_BOOL ? Boolean(body.a(i)) : body.op(i);
}

test("GVN compares materialized operands", () => {
  assert.equal(comparison(wide, OP_NUM_CMP, BOP_LT, x, x + 1), true);
  assert.equal(comparison(embedded, OP_NUM_CMP, BOP_LT, x, x + 1), false);
});

test("GVN strict equality observes target rounding", () => {
  assert.equal(comparison(wide, OP_STRICT_EQ, BOP_EQ, x, x + 1), false);
  assert.equal(comparison(embedded, OP_STRICT_EQ, BOP_EQ, x, x + 1), true);
  assert.equal(comparison(embedded, OP_STRICT_EQ, BOP_NE, x, x + 1), false);
  assert.equal(comparison(embedded, OP_STRICT_EQ, BOP_EQ, NaN, x), false);
  assert.equal(comparison(embedded, OP_STRICT_EQ, BOP_EQ, -0, 0), true);
  assert.equal(comparison(embedded, OP_STRICT_EQ, BOP_EQ, Number.MAX_VALUE, Infinity), true);
});

for (const sense of [BOP_EQ, BOP_NE]) {
  test(`strict comparison ${sense} requires a narrow proof even for static string`, () => {
    assert.equal(comparison(wide, OP_STRICT_EQ, sense, undefined, undefined, true), sense === BOP_EQ);
    assert.equal(comparison(wide, OP_STRICT_EQ, sense, undefined, undefined, false), OP_STRICT_EQ);
  });
}

function dispatch(boxed) {
  const b = builder(), body = b.body;
  const disc = body.newValue(VK_PARAM, MTY_NUMBER, 0);
  body.setValueRep(disc, REP_F64);
  const first = b.newBlock(), mod = new MirModule("test:m.ts", types);
  for (const key of [x + 1, x]) {
    const hit = key === x ? b.newBlock() : first, miss = b.newBlock();
    const lhs = boxed ? b.emit(OP_REP_BOX, MTY_UNKNOWN, disc) : disc;
    if (boxed) body.setValueRep(lhs, REP_VALUE);
    const rhs = boxed ? b.emit(OP_GLOBAL_GET, MTY_NUMBER, mod.internDef(key === x ? "test:m.ts#A" : "test:m.ts#B")) : literal(b, key);
    body.setValueRep(rhs, boxed ? REP_VALUE : REP_F64);
    b.br(b.emit(OP_STRICT_EQ, MTY_BOOLEAN, lhs, rhs, BOP_EQ), hit, miss);
    b.cur = hit;
    b.ret(disc);
    b.cur = miss;
  }
  b.ret(disc);
  const view = { ...embedded, switchKey: () => x };
  const changed = dispatchInitializedCases(view, mod, body, () => true);
  return { body, changed, first };
}

test("Val32 boxed discriminants cannot bypass payload rounding", () => {
  assert.equal(dispatch(true).changed, false);
});

test("final dispatch preserves first match when two f32 labels coincide", () => {
  const { body, changed, first } = dispatch(false);
  assert.ok(changed);
  const sw = body.blockOrder().find(block => body.termOp(block) === T_SWITCH);
  assert.deepEqual(body.switchCases(sw), [x]);
  assert.equal(body.edges(sw)[1].target, first);
});

test("initialized global labels use the declaring segment and target precision", async () => {
  const { compileSource } = await import("./support/front-end.mjs");
  const fe = await compileSource('import { K } from "./keys"; export function f() { return K; }',
    {}, { "keys.ts": "export const K = 16777217;" });
  const view = target => programViewOf(fe.program, undefined, fe.hirModules, undefined, undefined, false, false, true, target);
  assert.equal(view(wide.target).switchKey("demo:keys.ts#K"), x + 1);
  const wrapped = overrideProgramView(view(embedded.target), {});
  assert.equal(wrapped.switchKey("demo:keys.ts#K"), x);
  assert.deepEqual(wrapped.target, embedded.target);
});

test("target facts survive worker cloning and reject inconsistent precision", () => {
  assert.deepEqual(targetFacts(), wide.target);
  assert.throws(() => targetFacts(16));
  assert.throws(() => numericSemantics({ pointerWidth: 32, precision: 53 }));
  for (const { target } of [embedded, wide]) {
    const n = numericSemantics(structuredClone(target));
    const limit = 2 ** target.precision;
    assert.equal(n.exactIntegerLimit, limit);
    assert.equal(n.numberType, target.pointerWidth === 32 ? "float" : "double");
    assert.equal(n.supportsProvedIntNarrowing, target.pointerWidth === 64);
    for (const value of [limit - 1, limit, -limit]) assert.ok(n.exactInteger(value));
    for (const value of [limit + 2, -0, NaN, Infinity, -Infinity, 0.5]) assert.ok(!n.exactInteger(value));
    assert.equal(n.materialize(-0), -0);
    assert.equal(n.caseKey(-0), 0);
    for (const value of [NaN, Infinity, -Infinity, 2 ** 31, 1.5]) assert.equal(n.caseKey(value), undefined);
    assert.equal(n.caseKey(-(2 ** 31)), -(2 ** 31));
  }
  assert.equal(numericSemantics().materialize(Number("9007199254740993")), 2 ** 53);
  assert.equal(numericSemantics(embedded.target).caseKey(2147483647), undefined);
  assert.equal(numericSemantics(embedded.target).caseKey(x - 1), x - 1);
});

test("release leaves Embedded32 comparisons to the target until binary32 GVN is proved", async () => {
  const { compileSource } = await import("./support/front-end.mjs");
  const { lowerModuleMir1 } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { runReleasePasses } = await import("../src/mir/pipeline/release-pipeline.ts");
  const fe = await compileSource("export function f(): boolean { return 16777216 < 16777217; }");
  const release = ({ target }, options) => {
    const view = programViewOf(fe.program, undefined, fe.hirModules, undefined, undefined, false, false, true, target);
    const mod = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), view);
    const { body } = runReleasePasses(view, [mod], options).modules[0].instances.find(i => i.defKey === "demo:main.ts#f").func;
    const ret = () => body.valueDef(body.resolve(body.termVal(body.entryBlock)));
    return { view, body, ret };
  };
  for (const options of [{}, { disabled: new Set(["m3-narrow-int"]) },
    { disabled: new Set(["m3-gvn-fold"]) }, { optBisectLimit: 0 }]) {
    const { view, body, ret } = release(embedded, options);
    assert.equal(body.op(ret()), OP_NUM_CMP);
    // The disabled pass itself already folds with binary32 operands.
    gvnFold(body, view, () => true);
    assert.equal(body.op(ret()), OP_CONST_BOOL);
    assert.equal(body.a(ret()), 0);
    const folds = !options.disabled?.has("m3-gvn-fold") && options.optBisectLimit !== 0;
    const host = release(wide, options);
    assert.equal(host.body.op(host.ret()), folds ? OP_CONST_BOOL : OP_NUM_CMP);
    if (folds) assert.equal(host.body.a(host.ret()), 1);
  }
});
