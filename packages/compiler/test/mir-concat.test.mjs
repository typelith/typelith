import assert from "node:assert/strict";
import { test } from "node:test";
import { MirBody } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { gvnFold } from "../src/mir/optimization/m3-gvn-fold.ts";
import { MTY_STRING, OP_STR_CONCAT, OP_STR_JOIN, OP_GLOBAL_SET, VK_PARAM } from "../src/mir/ir/ops.ts";

function chain({ shared = false, effect = false, checked = false, balanced = false } = {}) {
  const body = new MirBody();
  const b = new MirBuilder(body, MTY_STRING);
  b.newEntryBlock();
  const args = Array.from({ length: 4 }, (_, k) => body.newValue(VK_PARAM, MTY_STRING, k));
  const concat = (a, c) => b.emit(OP_STR_CONCAT, MTY_STRING, a, c);
  const left = concat(args[0], args[1]);
  if (effect) b.emit(OP_GLOBAL_SET, 0, 0, args[2]);
  const right = balanced ? concat(args[2], args[3]) : args[2];
  const result = concat(left, right);
  if (shared) b.emit(OP_GLOBAL_SET, 0, 0, left);
  b.ret(result);
  gvnFold(body, { types: { getType: () => undefined } }, v => !checked || v !== args[0]);
  return { body, args, left, result, live: body.blockOrder().flatMap(k => body.instsOf(k)) };
}

test("single-use string chain becomes one join and physically removes intermediate concat", () => {
  const { body, args, left, result, live } = chain();
  assert.equal(body.blockOf(body.valueDef(left)), -1);
  assert.equal(body.op(body.valueDef(result)), OP_STR_JOIN);
  assert.deepEqual(body.listOperands(body.valueDef(result)), args.slice(0, 3));
  assert.equal(live.length, 1);
});

test("balanced string chain preserves operand order", () => {
  const { body, args, result, live } = chain({ balanced: true });
  assert.deepEqual(body.listOperands(body.valueDef(result)), args);
  assert.equal(live.length, 1);
});

for (const key of ["shared", "effect", "checked"]) {
  test(`concat fusion preserves ${key} boundary`, () => {
    const { body, live } = chain({ [key]: true });
    assert.equal(live.filter(i => body.op(i) === OP_STR_CONCAT).length, 2);
    assert.equal(live.filter(i => body.op(i) === OP_STR_JOIN).length, 0);
  });
}
