import { CodeGen } from "../../packages/compiler/src/emit/functions/m5-codegen.ts";
import assert from "node:assert/strict";
import {BIRTH_SKIP_ZCT} from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";
import {test} from "node:test";
import {
  fieldWriteTier, fieldGuardBeforeRetain,
} from "../../packages/compiler/src/mir/legalization/drc-plan.gen.ts";
import {
  birthQuietAt, stackLayoutPlan, stackInitValue, gcVerifyMirInstanceCertWith,
  gcCertFailureWith, CERT_BARRIER, CERT_OK,
} from "../../packages/compiler/src/mir/verification/mir-cert-verify.gen.ts";
import {
  OP_FIELD_GET, OP_FIELD_SET, OP_ALLOC_STACK, OP_RC_DEC, OP_RC_INC, OP_CLASS_NEW,
  VK_PARAM, VK_INST, REP_REF, REP_VALUE,
} from "../../packages/compiler/src/mir/ir/ops.ts";

test("field tiers, old vs new representation", () => {
  assert.equal(fieldWriteTier(true, false, false, true), 1);
  assert.equal(fieldWriteTier(false, true, true, false), 2);
  assert.equal(fieldWriteTier(false, true, false, false), 3);
  assert.equal(fieldWriteTier(false, false, true, false), 0);
  assert.equal(fieldWriteTier(false, false, false, true), 4);
  assert.deepEqual([0,1,2,3,4].map(fieldGuardBeforeRetain), [false,false,false,true,false]);
  for (const [op, lower] of [["retain", true], ["release", false]]) {
    let observed;
    CodeGen.prototype[op].call({ ifHeapRef(v, flag) { observed = [v, flag]; } }, "%v", lower);
    assert.deepEqual(observed, ["%v", lower]);
  }
});

const refuse = () => false;
const oracles = [refuse, refuse, refuse, refuse, refuse];
const param = VK_PARAM | REP_VALUE << 8;
const value = VK_INST | REP_VALUE << 8;
const ref = VK_INST | REP_REF << 8;
function barrier(mode) {
  return {
    order: [0,1,2,3], orderBlock: [0,0,0,0], params: [0,1], liveBlocks: [0], useInsts: [], useSlots: [], useValues: [],
    blocks: [0,-1,-1,0,0,0], values: [param,0,0,0, param,0,1,0, value,0,0,0],
    insts: [
      OP_FIELD_GET | mode << 8, 2, 0, 0,
      OP_RC_INC, -1, 1, -1,
      OP_FIELD_SET | mode << 8, -1, 0, 2,
      OP_RC_DEC, -1, 2, -1,
    ],
    extra: [17,8,17,8,1],
  };
}
test("checked guard precedes retain, same receiver, class and slot", () => {
  const ok = b => gcVerifyMirInstanceCertWith(b, ...oracles, () => 3, refuse);
  const row = b => gcCertFailureWith(b, ...oracles, () => 3, refuse, 2);
  assert.equal(ok(barrier(3)), true);
  assert.equal(row(barrier(3)), CERT_OK);
  for (const mutate of [
    b => b.extra[0]++, b => b.extra[1]++, b => b.insts[2]++,
    b => b.insts[0] = OP_FIELD_GET | 2 << 8, b => b.orderBlock[0]++,
    b => b.insts[6]++, b => b.insts[14]--,
  ]) {
    const b = barrier(3);
    mutate(b);
    assert.equal(row(b), CERT_BARRIER);
    assert.equal(ok(b), false);
  }
});
test("only raw writable load may separate birth and retain", () => {
  for (const tier of [2,3]) {
    const b = barrier(tier);
    b.insts.unshift(OP_CLASS_NEW, 1, 0, BIRTH_SKIP_ZCT);
    b.order.push(4);
    b.orderBlock.push(0);
    b.values.splice(4, 8, ref,0,0,0, ref,0,1,0);
    b.params = [0];
    assert.equal(birthQuietAt(b, 1), tier === 2);
    assert.equal(gcVerifyMirInstanceCertWith(b, ...oracles, () => tier, refuse), tier === 2);
  }
});
test("stack layout and complete reinitialization including ext", () => {
  assert.equal(stackLayoutPlan(false,true,true,2,0), 0);
  assert.equal(stackLayoutPlan(true,true,true,3,2), 1);
  assert.equal(stackLayoutPlan(true,false,true,3,2), -1);
  assert.equal(stackLayoutPlan(true,true,false,3,2), -1);
  assert.equal(stackLayoutPlan(true,true,true,3,1), -1);
  const b = {
    ...barrier(1), insts: [OP_ALLOC_STACK | 1 << 8, 2,-1,3],
    order: [0], orderBlock: [0], extra: [17,2,1,0],
    values: [param,0,0,0, param,0,1,0, ref,0,0,0],
  };
  const ok = () => gcVerifyMirInstanceCertWith(b, ...oracles, () => 1, (id,n) => id === 17 && n === 3);
  assert.equal(ok(), true);
  assert.deepEqual([0,1,2].map(slot => stackInitValue(b,0,slot)), [-1,1,0]);
  b.extra.pop();
  assert.equal(ok(), false);
});
