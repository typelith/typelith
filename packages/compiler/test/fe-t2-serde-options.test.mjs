import assert from "node:assert/strict";
import { test } from "node:test";
import { createHirEditor } from "../src/hir/tree/ops.ts";
import { UOP_NEG } from "../src/hir/schema.ts";
import { WorkSeg } from "../src/hir/tree/segment.ts";
import { optionsOf } from "../src/fe/passes/t2/serde/serde-options.ts";

// String(-0) is "0", so a folded negative-zero literal used to hash like +0 and share its
// specialized decoder. Source `-0` reaches the pass as a unary negation (a separate path); only a literal
// node already holding -0 (the result of an earlier constant fold) exercises the number branch.
function hashOfDefault(make) {
  const w = WorkSeg.createEmpty("app:main.ts", "tir");
  const e = createHirEditor(w);
  const num = w.types.internNumber();
  const any = w.types.internUnknown();
  const prop = (name, value) => e.objProp(w.internStr(name), value, any);
  const options = e.objectLit(any, [prop("defaults", e.objectLit(any, [prop("x", make(e, num))]))]);
  return optionsOf(w, options).key;
}

test("a folded -0 default hashes apart from +0, and equal values hash alike", () => {
  const pos = hashOfDefault((e, num) => e.litNum(num, 0));
  const neg = hashOfDefault((e, num) => e.litNum(num, -0));
  const negUnary = hashOfDefault((e, num) => e.unary(num, UOP_NEG, e.litNum(num, 0)));
  assert.notEqual(neg, pos);
  assert.notEqual(negUnary, pos);
  assert.equal(hashOfDefault((e, num) => e.litNum(num, 0)), pos);
  assert.equal(hashOfDefault((e, num) => e.litNum(num, -0)), neg);
  assert.notEqual(hashOfDefault((e, num) => e.litNum(num, 1)), pos);
});

test("renameAll keeps a name's leading underscores", () => {
  const w = WorkSeg.createEmpty("app:main.ts", "tir");
  const e = createHirEditor(w);
  const any = w.types.internUnknown(), str = w.types.internString();
  const wire = (convention, name) => optionsOf(w, e.objectLit(any, [e.objProp(w.internStr("renameAll"), e.litStr(str, convention), any)])).wire(name);
  assert.deepEqual(["_id", "__typeName"].map((name) => wire("snake_case", name)), ["_id", "__type_name"]);
  assert.equal(wire("camelCase", "__user_name"), "__userName");
});
