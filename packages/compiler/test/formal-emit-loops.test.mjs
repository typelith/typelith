import assert from "node:assert/strict";
import { test } from "node:test";
import { TUP_REQ, TY_CLASS, TY_FUNC, TY_TUPLE } from "../src/hir/types/types.ts";
import { resolvedId, subtypeStep, SUBTYPE_FUEL, unwrapDelayed } from "../src/hir/types/subtype.gen.ts";

// (generator side): list recursion in tail position is a loop, so a 10,000-element list neither overflows
// the stack nor copies a tail per step. The list walks are private, so each one is reached through `subtypeStep`.
const N = 10_000;
const SUB = 1_000_001, SUP = 1_000_002;
const rec = (a, b) => a === b;
const ids = Array.from({ length: N }, (_, i) => i + 1);
const lastChanged = (xs, change) => xs.with(N - 1, change(xs[N - 1]));

// One subtype step between two table rows; every other type id is an opaque leaf that only fits itself.
function step(sub, sup) {
  const ctx = { getType: (id) => (id === SUB ? sub : id === SUP ? sup : undefined),
    projectSuperclassArgs: undefined, isSubclassOf: undefined, getTypeParamVariance: () => "covariant" };
  return subtypeStep(ctx, rec, SUB, SUP);
}

function timed(f) {
  const start = process.cpuUsage();
  const result = f();
  const { user, system } = process.cpuUsage(start);
  return [result, (user + system) / 1000];
}

test("10,000-element tuple subtype is a loop: true, no RangeError, linear time", () => {
  const tuple = (elements, readonly) => ({ tag: TY_TUPLE, elements, readonly });
  const elems = ids.map((type) => ({ kind: TUP_REQ, type }));
  const [ok, ms] = timed(() => step(tuple(elems, true), tuple(elems, true)));
  assert.equal(ok, true);
  assert.ok(ms < 200, `tuple walk took ${ms} ms`);
  assert.equal(step(tuple(elems, false), tuple(elems, false)), true);
  const flipped = lastChanged(elems, (e) => ({ ...e, type: 0 }));
  assert.equal(step(tuple(flipped, false), tuple(elems, false)), false);
  assert.equal(step(tuple(flipped, true), tuple(elems, true)), false);
});

test("10,000 fixed parameters, type parameters and type arguments compare in a loop", () => {
  const func = (params, typeParams = []) =>
    ({ tag: TY_FUNC, signatures: [{ typeParams, params, returnType: 1, thisType: 0 }] });
  const params = ids.map((type) => ({ type, optional: false, rest: false }));
  const [ok, ms] = timed(() => step(func(params), func(params)));
  assert.equal(ok, true);
  assert.ok(ms < 200, `parameter walk took ${ms} ms`);
  assert.equal(step(func(lastChanged(params, (p) => ({ ...p, type: 0 }))), func(params)), false);

  const tps = ids.map(() => ({ paramId: 0, constraint: 0, defaultType: 0 }));
  assert.equal(step(func([], tps), func([], tps)), true);
  assert.equal(step(func([], lastChanged(tps, (tp) => ({ ...tp, constraint: 1 }))), func([], tps)), false);

  const cls = (typeArgs) => ({ tag: TY_CLASS, def: "m#C", typeArgs });
  assert.equal(step(cls(ids), cls(ids)), true);
  assert.equal(step(cls(lastChanged(ids, () => 0)), cls(ids)), false);
});

test("resolvedId of a plain type allocates no list", () => {
  const entry = { tag: 0 };
  let calls = 0;
  const plain = { getType: () => (calls++, entry), projectSuperclassArgs: undefined, isSubclassOf: undefined,
    getTypeParamVariance: undefined };
  assert.equal(resolvedId(plain, 7), 7);
  assert.equal(calls, 1);
  const seen = [];
  assert.equal(unwrapDelayed(SUBTYPE_FUEL, plain, seen, 7), 7);
  assert.equal(seen.length, 0);
});
