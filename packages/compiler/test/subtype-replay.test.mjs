import assert from "node:assert/strict";
import { test } from "node:test";
import { TypeTable, TY_ARRAY, TY_TPARAM, TY_DELAYED, DELAYED_AWAITED } from "../src/hir/types/types.ts";
import { isSubtypeOf, subtypeEvidence } from "../src/hir/types/subtype-driver.ts";
import { replaySubtype, subtypeRowOk } from "../src/hir/types/subtype.gen.ts";
import { createTableContext } from "../src/hir/types/template-match.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { FrozenClassHierarchy } from "../src/fe/assemble/classes.ts";

test("mutually recursive proofs survive SEC_TYPES and reject missing or forged edges", () => {
  const t = new TypeTable();
  const a = t.reserveSlot(), b = t.reserveSlot(), c = t.reserveSlot(), d = t.reserveSlot();
  const str = t.internString(), num = t.internNumber();
  for (const [id, elem] of [[a, b], [b, a], [c, d], [d, c]]) {
    t.fillSlot(id, { tag: TY_ARRAY, elem, readonly: true });
  }
  const table = TypeTable.fromWords(t.toWords());
  const proof = subtypeEvidence(table, a, c);
  assert.ok(proof.length >= 2);
  assert.equal(replaySubtype(table, proof, a, c), true);
  assert.equal(isSubtypeOf(table, a, c), true);
  assert.equal(replaySubtype(table, proof.slice(1), a, c), false);
  assert.equal(replaySubtype(table, [...proof, {rawSub: str, rawSup: num, sub: str, sup: num}], a, c), false);
  const bad = t.internArray(str, true);
  assert.equal(subtypeEvidence(t, a, bad), undefined);
  assert.equal(replaySubtype(t, proof, a, bad), false);
  assert.equal(isSubtypeOf(t, a, bad), false);
});

test("normalization evidence is recomputed and unfinished delayed cycles cannot justify replay", () => {
  const t = new TypeTable();
  const str = t.internString(), num = t.internNumber(), lit = t.internLitString("x");
  const spec = { op: DELAYED_AWAITED, target: lit };
  const chain = t.internDelayed(spec, t.internDelayed(spec, lit));
  const a = t.internArray(chain, true), b = t.internArray(str, true);
  const proof = subtypeEvidence(t, a, b);
  assert.equal(proof[0].sub, lit);
  assert.equal(replaySubtype(t, proof, a, b), true);
  assert.equal(replaySubtype(t, [{...proof[0], rawSub: num}], a, b), false);
  assert.equal(replaySubtype(t, [{...proof[0], sub: str}], a, b), false);
  assert.equal(isSubtypeOf(TypeTable.fromWords(t.toWords()), chain, str), true);
  const loop = t.reserveSlot();
  t.fillSlot(loop, { tag: TY_DELAYED, spec, resolved: loop });
  assert.equal(isSubtypeOf(t, loop, loop), false);
  assert.throws(() => TypeTable.fromWords(t.toWords()), /invalid subtype dependency/);
});

test("bounds descend through expansion, permit F-bounds and reject direct cycles and dangling ids", () => {
  const t = new TypeTable(), p = t.reserveSlot();
  const bound = t.internIface("I", [p]);
  const row = t.internObject({members: [{name: "child", type: p}]});
  t.fillSlot(p, {tag: TY_TPARAM, owner: "I", index: 0, name: "T", constraint: bound, defaultType: 0});
  const table = TypeTable.fromWords(t.toWords());
  const ctx = createTableContext(table, {expandIface: (d, args) => d === "I" && args[0] === p ? row : undefined});
  const rank = [];
  rank[p] = 3;
  rank[bound] = 2;
  rank[row] = 1;
  const lt = (a, b) => rank[a] < rank[b];
  for (const id of [p, bound, row]) assert.equal(subtypeRowOk(ctx, lt, id), true);
  assert.equal(subtypeRowOk(createTableContext(table, {expandIface: () => p}), lt, bound), false);
  assert.equal(isSubtypeOf(ctx, p, row), true);
  const q = t.reserveSlot();
  t.fillSlot(q, {tag: TY_TPARAM, owner: "X", index: 0, name: "X", constraint: q, defaultType: 0});
  assert.throws(() => TypeTable.fromWords(t.toWords()), /invalid subtype dependency/);
  assert.equal(isSubtypeOf(t, q, t.internNumber()), false);
  const dangling = new TypeTable();
  dangling.internArray(99);
  assert.throws(() => TypeTable.fromWords(dangling.toWords()), /dangling id/);
});

test("public replay checks descent even for a self-supporting certificate", () => {
  for (const cyclic of [false, true]) {
    const t = new TypeTable();
    const p = t.reserveSlot(), num = t.internNumber();
    t.fillSlot(p, {tag: TY_TPARAM, owner: "X", index: 0, name: "T", constraint: cyclic ? p : num, defaultType: 0});
    const edge = {rawSub: p, rawSup: num, sub: p, sup: num};
    assert.equal(replaySubtype(t, [edge], p, num), !cyclic);
    assert.equal(isSubtypeOf(t, p, num), !cyclic);
  }
});

test("PSEC_CLASSES rejects a changed invariant slot and validates superclass paths", () => {
  const entry = (defKey, ancestorChain, indices) => ({methodTable: [], layout: {
    defKey, name: defKey, moduleKey: "m", flags: 0, declId: 1, ancestorChain, superDef: ancestorChain[0],
    typeParamCount: 2, typeParamVariances: ["invariant", "invariant"], fields: [], ownFieldCount: 0,
    vtableSlots: [], literalKeys: [], superArgs: indices.map(paramIndex => ({kind: "param", paramIndex, moduleKey: "m", localTypeId: 1})),
  }});
  const entries = [entry("A", [], []), entry("B", ["A"], [1, 0]), entry("C", ["B", "A"], [1, 0])];
  const strings = [""];
  const mem = FrozenClassHierarchy.createFromMemory(undefined, new Map(), entries, new Map());
  const words = mem.encodeWords({
    intern(s) {
      if (!strings.includes(s)) strings.push(s);
      return strings.indexOf(s);
    },
  });
  const read = () => FrozenClassHierarchy.fromViews({get: i => strings[i]}, words);
  assert.deepEqual(read().projectSuperclassArgs("B", [1, 2], "A"), [2, 1]);
  assert.deepEqual(read().projectSuperclassArgs("C", [1, 2], "A"), [1, 2]);
  assert.equal(read().projectSuperclassArgs("B", [1], "A"), undefined);
  assert.equal(read().getTypeParamVariance("A", 0), "invariant");
  const types = new TypeTable();
  const n = types.internNumber(), s = types.internString();
  const mir = programViewOf({ classes: read(), types, entryExports: [], overloads: [] }).subtypeCtx;
  const source = types.internClass("B", [n, s]);
  assert.equal(isSubtypeOf(mir, source, types.internClass("A", [s, n])), true);
  assert.equal(isSubtypeOf(mir, source, types.internClass("A", [n, s])), false);
  const pool = words.length - words[2];
  // First selector of B. An invalid index must not resolve even if a
  // malformed caller supplies more arguments than B declares.
  const index = pool + 5;
  assert.equal(words[index], 1);
  words[index] = 2;
  assert.equal(read().projectSuperclassArgs("B", [1, 2, 3], "A"), undefined);
  words[index] = 1;
  words[pool] = 9;
  assert.throws(() => read().getTypeParamVariance("A", 0), /unknown variance code 9/);
});

test("declared type-parameter variance round-trips through PSEC_CLASSES and drives checkTypeArgs", () => {
  const layout = (defKey, ancestorChain, typeParamVariances) => ({methodTable: [], layout: {
    defKey, name: defKey, moduleKey: "m", flags: 0, declId: 1, ancestorChain, superDef: ancestorChain[0],
    typeParamCount: typeParamVariances.length, typeParamVariances, fields: [], ownFieldCount: 0,
    vtableSlots: [], literalKeys: [], superArgs: [],
  }});
  const declared = ["covariant", "contravariant", "invariant", "bivariant"];
  const entries = [layout("Animal", [], []), layout("Dog", ["Animal"], []), layout("G", [], declared)];
  const strings = [""];
  const words = FrozenClassHierarchy.createFromMemory(undefined, new Map(), entries, new Map()).encodeWords({
    intern(s) {
      if (!strings.includes(s)) strings.push(s);
      return strings.indexOf(s);
    },
  });
  const classes = FrozenClassHierarchy.fromViews({get: i => strings[i]}, words);
  declared.forEach((v, i) => assert.equal(classes.getTypeParamVariance("G", i), v));
  const types = new TypeTable();
  const animal = types.internClass("Animal"), dog = types.internClass("Dog"), n = types.internNumber();
  const ctx = programViewOf({ classes, types, entryExports: [], overloads: [] }).subtypeCtx;
  const g = (a, b, c, d) => types.internClass("G", [a, b, c, d]);
  // out T widens, in T narrows, in out T admits neither, bivariant admits either
  assert.equal(isSubtypeOf(ctx, g(dog, animal, n, dog), g(animal, dog, n, animal)), true);
  assert.equal(isSubtypeOf(ctx, g(animal, animal, n, dog), g(dog, animal, n, dog)), false);
  assert.equal(isSubtypeOf(ctx, g(dog, dog, n, dog), g(dog, animal, n, dog)), false);
  assert.equal(isSubtypeOf(ctx, g(dog, animal, dog, dog), g(dog, animal, animal, dog)), false);
  assert.equal(isSubtypeOf(ctx, g(dog, animal, dog, dog), g(dog, animal, dog, animal)), true);
  assert.equal(isSubtypeOf(ctx, g(dog, animal, dog, animal), g(dog, animal, dog, dog)), true);
});
