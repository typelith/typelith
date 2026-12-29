// isPureCallableGuard (mir/ir/type-class.ts): the only condition under which m3-gvn-fold may fold a convert.check of a known
// closure. refKindOf alone says REFK_FUNCTION for an intersection with a function member, whose guard still
// requires the structural / class members.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { TY_FUNC, TY_INTERSECTION, TY_NUMBER, TY_OBJECT, TY_TPARAM, TY_UNION } from "../src/hir/types/types.ts";
import { REFK_FUNCTION, isPureCallableGuard, refKindOf } from "../src/mir/ir/type-class.ts";

const FN = { tag: TY_FUNC, signatures: [] };
const ROW = { tag: TY_OBJECT, members: [{ name: "x", type: 1, flags: 0 }], callSignatures: [], constructSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 };
const TABLE = {
  1: { tag: TY_NUMBER },
  2: FN,
  3: ROW,
  4: { tag: TY_INTERSECTION, members: [2, 3] },
  5: { tag: TY_UNION, members: [2, 2] },
  6: { tag: TY_TPARAM, owner: "m#f", index: 0, name: "U", constraint: 2, defaultType: 0 },
  7: { tag: TY_UNION, members: [2, 1] },
};
const types = { getType: (id) => TABLE[id] };

describe("isPureCallableGuard", () => {
  it("a function type, a union of functions and a function-constrained type parameter test callability only", () => {
    for (const t of [2, 5, 6]) assert.equal(isPureCallableGuard(types, t), true, `type ${t}`);
  });
  it("an intersection of a function with a structural row keeps its guard although refKindOf says function", () => {
    assert.equal(refKindOf(types, 4), REFK_FUNCTION);
    assert.equal(isPureCallableGuard(types, 4), false);
  });
  it("non-function atoms and unknown ids are not pure callability", () => {
    for (const t of [1, 3, 7, 0, 99]) assert.equal(isPureCallableGuard(types, t), false, `type ${t}`);
  });
});
