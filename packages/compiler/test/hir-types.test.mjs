import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_TYPE,
  asStrId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  DELAYED_AWAITED,
  DELAYED_INDEX_ACCESS,
  ADMITS_BIGINT,
  ADMITS_BOOLEAN,
  ADMITS_NUMBER,
  ADMITS_STRING,
  OBJ_ADMITS_SHIFT,
  LIT_BOOLEAN,
  LIT_NUMBER,
  LIT_STRING,
  MACH_F32,
  MACH_I32,
  MACH_I64,
  MACH_U32,
  MEM_METHOD,
  MEM_OPTIONAL,
  MEM_READONLY,
  OBJ_FLAG_CLASS_CTOR,
  OBJ_FLAG_HAS_CTORS,
  SYM_ASYNC_DISPOSE,
  SYM_ASYNC_ITERATOR,
  SYM_DISPOSE,
  SYM_ITERATOR,
  TUP_OPT,
  TUP_REQ,
  TUP_REST,
  TY_BOOLEAN,
  TY_DELAYED,
  TY_FUNC,
  TY_INTERSECTION,
  TY_LIT,
  TY_NEVER,
  TY_NUMBER,
  TY_OBJECT,
  TY_STRING,
  TY_UNDEFINED,
  TY_UNION,
  TY_VOID,
  TypeTable,
} from "../src/hir/types/types.ts";
import { classifyConvert, isSubtypeOf } from "../src/hir/types/subtype-driver.ts";
import { createTableContext } from "../src/hir/types/template-match.ts";
import { compileSource } from "./support/front-end.mjs";

const MOD_APP = makeModuleKey("app", "src/main.ts");
it("checks primitive admission for structural and instantiated interface targets", () => {
  const t = new TypeTable();
  const num = t.internNumber();
  const member = { name: "length", type: num, flags: MEM_READONLY };
  const weak = t.internObject({ members: [{ name: "a", type: num, flags: MEM_OPTIONAL }] });
  const groups = [
    [ADMITS_STRING, [t.internString(), t.internLitString("abc"), t.internTemplate("s", []),
      t.internEnum("S", [{ name: "A", kind: LIT_STRING, strValue: "a" }])]],
    [ADMITS_NUMBER, [num, t.internLitNumber(1), t.internMachine(MACH_I32), t.internMachine(MACH_U32), t.internMachine(MACH_F32),
      t.internEnum("N", [{ name: "A", kind: LIT_NUMBER, numValue: 1 }])]],
    [ADMITS_BOOLEAN, [t.internBoolean(), t.internLitBoolean(false)]],
    [ADMITS_BIGINT, [t.internBigInt(), t.internLitBigInt(5n)]],
  ];
  for (const [mask] of groups) {
    const shape = t.internObject({ members: [member], flags: mask << OBJ_ADMITS_SHIFT });
    const iface = t.internIface("I", [], mask);
    for (const target of [shape, iface]) {
      for (const [bit, sources] of groups) {
        for (const source of sources) {
          assert.equal(classifyConvert(t, source, target), mask === bit ? "widen" : "check");
          assert.equal(isSubtypeOf(t, source, weak), false);
        }
      }
      assert.equal(isSubtypeOf(t, t.internMachine(MACH_I64), target), false);
    }
  }
});

const MOD_LIB = makeModuleKey("lib", "src/models.ts");

it("finds every distinct word tuple after repeated local interner resizes", () => {
  const table = new TypeTable();
  const owners = Array.from({ length: 1024 }, (_, i) => makeDefKey(makeModuleKey("app", "growth.ts"), "C" + i));
  const ids = owners.map(owner => table.internClass(owner, []));
  assert.equal(new Set(ids).size, owners.length);
  assert.deepEqual(owners.map(owner => table.internClass(owner, [])), ids);
});

it("unwraps resolved delayed chains of any depth and terminates on unresolved and cyclic types", () => {
  const table = new TypeTable();
  const number = table.internNumber();
  const spec = { op: DELAYED_AWAITED, target: number };
  let chain = number;
  for (let i = 0; i < 20; i++) chain = table.internDelayed(spec, chain);
  assert.equal(TypeTable.unwrapLocalType(table, chain), number);
  const unresolved = table.internDelayed(spec);
  assert.equal(TypeTable.unwrapLocalType(table, unresolved), unresolved);
  const cycle = table.reserveSlot();
  table.fillSlot(cycle, { tag: TY_DELAYED, spec, resolved: cycle });
  assert.equal(TypeTable.unwrapLocalType(table, cycle), cycle);
});

describe("TypeTable SSOT constructors, hash-consing, and lossless binary round-trip", () => {
  it("interns and deduplicates all 28 type constructors and preserves IEEE-754 special values", () => {
    const t = new TypeTable();
    assert.equal(t.getType(NO_TYPE), undefined);

    // 10 primitives
    const tVoid = t.internVoid();
    const tUndef = t.internUndefined();
    const tNull = t.internNull();
    const tBool = t.internBoolean();
    const tNum = t.internNumber();
    const tBig = t.internBigInt();
    const tStr = t.internString();
    const tNever = t.internNever();
    const tUnk = t.internUnknown();
    const tObjKw = t.internObjectKeyword();

    assert.equal(t.internVoid(), tVoid);
    assert.equal(t.internNumber(), tNum);
    assert.equal(t.internString(), tStr);
    assert.equal(t.internObjectKeyword(), tObjKw);

    // 4 well-known symbols
    const sIter = t.internWellKnownSym(SYM_ITERATOR);
    const sAsyncIter = t.internWellKnownSym(SYM_ASYNC_ITERATOR);
    const sDisp = t.internWellKnownSym(SYM_DISPOSE);
    const sAsyncDisp = t.internWellKnownSym(SYM_ASYNC_DISPOSE);
    assert.equal(t.internWellKnownSym(SYM_ITERATOR), sIter);
    assert.notEqual(sIter, sAsyncIter);
    assert.notEqual(sDisp, sAsyncDisp);

    // Literals including +0 vs -0 and NaN
    const litHello = t.internLitString("hello");
    assert.equal(t.internLitString("hello"), litHello);
    const litPosZero = t.internLitNumber(0);
    const litNegZero = t.internLitNumber(-0);
    const litNaN = t.internLitNumber(Number.NaN);
    assert.notEqual(litPosZero, litNegZero);
    assert.equal(t.internLitNumber(-0), litNegZero);
    assert.equal(t.internLitNumber(Number.NaN), litNaN);
    const litTrue = t.internLitBoolean(true);
    const litFalse = t.internLitBoolean(false);
    const litBig = t.internLitBigInt(9007199254740993n);
    assert.equal(t.internLitBigInt("9007199254740993"), litBig);

    // Template literal
    const unionAB = t.internUnion([t.internLitString("a"), t.internLitString("b")]);
    const tpl = t.internTemplate("pre_", [{ type: unionAB, literal: "_suf" }]);
    assert.equal(t.internTemplate("pre_", [{ type: unionAB, literal: "_suf" }]), tpl);

    // Nominal & compound constructors
    const defAnimal = makeDefKey(MOD_LIB, "Animal");
    const defIface = makeDefKey(MOD_LIB, "Serializable");
    const defFn = makeDefKey(MOD_APP, "identity");
    const defEnum = makeDefKey(MOD_APP, "Status");

    const polyThis = t.internPolyThis(defAnimal);
    const iface = t.internIface(defIface, [tStr]);
    const obj = t.internObject({
      members: [
        { name: "z", type: tNum, flags: MEM_READONLY },
        { name: "a", type: tStr, flags: MEM_OPTIONAL },
        { name: "@@iterator", type: tUnk, flags: MEM_METHOD, sym: SYM_ITERATOR },
      ],
    });
    const dict = t.internObject({
      members: [],
      stringIndex: { valueType: tNum, readonly: false },
    });
    const arr = t.internArray(tStr);
    const roArr = t.internArray(tStr, true);
    assert.notEqual(arr, roArr);

    const tup = t.internTuple(
      [
        { kind: TUP_REQ, type: tStr, label: "tag" },
        { kind: TUP_REST, type: tNum, label: "scores" },
      ],
      true,
    );

    const tp = t.internTParam(defFn, 0, "T", tObjKw, tStr);
    const fn = t.internFunc([
      {
        typeParams: [{ name: "T", paramId: tp, constraint: tObjKw, defaultType: tStr }],
        params: [
          { name: "x", type: tp },
          { name: "opt", type: tNum, optional: true },
          { name: "rest", type: arr, rest: true },
        ],
        returnType: tp,
      },
      {
        params: [{ name: "x", type: tStr }],
        returnType: tStr,
      },
    ]);

    const inter = t.internIntersection([
      t.internUnion([tStr, tNum]),
      t.internUnion([tNum, tBool]),
    ]);

    // Delayed types (keeping both unreduced spec and the checker resolved result)
    const awaited = t.internDelayed({ op: DELAYED_AWAITED, target: tp });
    assert.notEqual(awaited, t.internDelayed({ op: DELAYED_AWAITED, target: obj }));
    const dAwaited = t.internDelayed({ op: DELAYED_AWAITED, target: obj }, unionAB);
    const dIdx = t.internDelayed({ op: DELAYED_INDEX_ACCESS, objectType: obj, indexType: t.internLitString("z") }, tNum);

    const en = t.internEnum(defEnum, [
      { name: "Idle", kind: LIT_NUMBER, numValue: 0 },
      { name: "Done", kind: LIT_STRING, strValue: "DONE" },
    ]);

    const m32 = t.internMachine(MACH_I32);
    const mu32 = t.internMachine(MACH_U32);
    const m64 = t.internMachine(MACH_I64);
    const mf32 = t.internMachine(MACH_F32);
    assert.notEqual(m32, mu32);
    assert.equal(isSubtypeOf(t, m32, mu32), false);
    assert.equal(isSubtypeOf(t, mu32, m32), false);
    assert.equal(classifyConvert(t, m32, mu32), "check");
    assert.equal(classifyConvert(t, mu32, m32), "check");
    assert.equal(isSubtypeOf(t, mu32, tNum), true);
    assert.equal(classifyConvert(t, mu32, tNum), "widen");
    const boxNum = t.internBox(tNum);

    // Union flattening, dropping never, and normalizeBoolean / normalizeBoolean
    assert.equal(t.internUnion([]), tNever);
    assert.equal(t.internUnion([tNever, tStr, tNever]), tStr);
    const nestedU = t.internUnion([t.internUnion([tStr, tNull]), t.internUnion([tNum, tNever, tStr])]);
    const directU = t.internUnion([tNum, tNull, tStr]);
    assert.equal(nestedU, directU);

    const rawBoolLits = t.internUnion([litTrue, litFalse]);
    assert.equal(t.getType(rawBoolLits)?.tag, TY_UNION);
    assert.equal(t.normalizeBoolean(rawBoolLits), tBool);
    assert.equal(t.internUnion([litFalse, litTrue], { normalizeBoolean: true }), tBool);
    assert.equal(
      t.internUnion([litTrue, tStr, litFalse], { normalizeBoolean: true }),
      t.internUnion([tBool, tStr]),
    );

    // Intersection flattening and never collapse
    assert.equal(t.internIntersection([tStr, tNever, tNum]), tNever);
    assert.equal(t.internIntersection([tStr, tStr]), tStr);

    // Standalone binary round-trip
    const words = t.toWords();
    const restored = TypeTable.fromWords(words);
    assert.equal(restored.size, t.size);
    for (let id = 1; id <= t.size; id++) {
      assert.deepEqual(restored.getType(id), t.getType(id), `mismatch at TypeId ${id}`);
      assert.equal(restored.canonKeyOf(id), t.canonKeyOf(id));
    }
    const negZeroEntry = restored.getType(litNegZero);
    assert.equal(negZeroEntry?.tag, TY_LIT);
    assert.equal(negZeroEntry.lit.kind, LIT_NUMBER);
    assert.equal(Object.is(negZeroEntry.lit.value, -0), true);
    assert.equal(restored.internString(), tStr);

    // External SEC_STRINGS pool round-trip
    const extPool = [""];
    const extMap = new Map([["", asStrId(0)]]);
    const extWords = t.toWords({
      intern(s) {
        const hit = extMap.get(s);
        if (hit !== undefined) return hit;
        const sid = asStrId(extPool.length);
        extPool.push(s);
        extMap.set(s, sid);
        return sid;
      },
    });
    const restoredExt = TypeTable.fromWords(extWords, (sid) => extPool[sid] ?? "");
    assert.deepEqual(restoredExt.toWords(), words);

    // Ensure unused refs are inspected
    for (const id of [tUndef, tBool, tBig, polyThis, iface, dict, tup, fn, inter, dAwaited, dIdx, en, m32, m64, mf32, boxNum]) {
      assert.notEqual(restoredExt.getType(id), undefined);
    }
  });

  // The checker writes only `T[K]` and `Awaited<T>`; the never-emitted keyof / mapped / conditional ops (1 / 3 / 4) are
  // retired, so a TYPS row carrying one is malformed input, not a conditional type (the old reader's fall-through)
  it("rejects a delayed row whose op is a retired number", () => {
    const t = new TypeTable();
    t.internDelayed({ op: DELAYED_AWAITED, target: t.internNumber() });
    const words = t.toWords();
    const at = words.findIndex((w, i) => w === TY_DELAYED && words[i + 1] === DELAYED_AWAITED);
    assert.ok(at > 0, "the delayed row is in the words");
    assert.equal(TypeTable.fromWords(words).size, t.size);
    for (const op of [1, 3, 4]) {
      const bad = Int32Array.from(words);
      bad[at + 1] = op;
      assert.throws(() => TypeTable.fromWords(bad), new RegExp(`unknown delayed op ${op}\\b`));
    }
  });

  it("supports reserveSlot() + fillSlot() for self-recursive and mutually recursive types with lossless serialization", () => {
    const t = new TypeTable();
    const tNum = t.internNumber();
    const tNull = t.internNull();

    // Self-recursive linked list: Node = { value: number; next: Node | null }
    const nodeSlot = t.reserveSlot();
    assert.equal(t.hasUnfilledSlots(), true);
    const nextUnion = t.internUnion([nodeSlot, tNull]);
    t.fillSlot(nodeSlot, {
      tag: TY_OBJECT,
      members: [
        { name: "value", type: tNum, flags: 0, sym: 0 },
        { name: "next", type: nextUnion, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    assert.equal(t.hasUnfilledSlots(), false);

    // Deferred union [nodeSlot, tNull] must now be canonically ordered: builtin null ("0:...") < structural object ("2:...")
    const nextEntry = t.getType(nextUnion);
    assert.equal(nextEntry?.tag, TY_UNION);
    assert.deepEqual(nextEntry.members, [tNull, nodeSlot]);

    // Round-trip recursive table
    const restored = TypeTable.fromWords(t.toWords());
    assert.equal(restored.canonKeyOf(nodeSlot), t.canonKeyOf(nodeSlot));
    assert.deepEqual(restored.getType(nodeSlot), t.getType(nodeSlot));
  });
});

describe("Canonical keys of cyclic entries (REV3-3 ①: one pass over the SCCs, keys independent of the entry path)", () => {
  const obj = (members) => ({ tag: TY_OBJECT, members, callSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 });
  /** n mutually referencing objects U_i = { v_i: number; f_j: U_j | null (j ≠ i) }, built in `order`; returns key per i */
  const dense = (n, order) => {
    const t = new TypeTable();
    const num = t.internNumber();
    const nul = t.internNull();
    const slot = new Array(n);
    for (const i of order) slot[i] = t.reserveSlot();
    for (const i of order) {
      const members = [{ name: `v${i}`, type: num, flags: 0, sym: 0 }];
      for (let j = 0; j < n; j++) if (j !== i) members.push({ name: `f${j}`, type: t.internUnion([slot[j], nul]), flags: 0, sym: 0 });
      t.fillSlot(slot[i], obj(members));
    }
    return slot.map((id) => t.canonKeyOf(id));
  };

  it("keys a dense SCC of 12 mutually recursive objects in well under a second, the same whatever the entry order", () => {
    const n = 12;
    const u0 = process.cpuUsage();
    const forward = dense(n, [...Array(n).keys()]);
    const { user, system } = process.cpuUsage(u0);
    const elapsed = (user + system) / 1000;
    assert.ok(elapsed < 2000, `dense SCC of ${n} took ${elapsed.toFixed(0)} ms CPU (the path-based keys were factorial)`);
    const backward = dense(n, [...Array(n).keys()].reverse());
    assert.deepEqual(backward, forward);
    assert.equal(new Set(forward).size, n, "the n entries differ (each has its own v_i)");
  });

  it("gives bisimilar cyclic entries the same key (a one-entry loop and its two-entry unrolling)", () => {
    const t = new TypeTable();
    const num = t.internNumber();
    const nul = t.internNull();
    const a = t.reserveSlot();
    t.fillSlot(a, obj([{ name: "v", type: num, flags: 0, sym: 0 }, { name: "next", type: t.internUnion([a, nul]), flags: 0, sym: 0 }]));
    const b = t.reserveSlot();
    const c = t.reserveSlot();
    t.fillSlot(b, obj([{ name: "v", type: num, flags: 0, sym: 0 }, { name: "next", type: t.internUnion([c, nul]), flags: 0, sym: 0 }]));
    t.fillSlot(c, obj([{ name: "v", type: num, flags: 0, sym: 0 }, { name: "next", type: t.internUnion([b, nul]), flags: 0, sym: 0 }]));
    assert.equal(t.canonKeyOf(b), t.canonKeyOf(a));
    assert.equal(t.canonKeyOf(c), t.canonKeyOf(a));
    const d = t.reserveSlot();
    t.fillSlot(d, obj([{ name: "w", type: num, flags: 0, sym: 0 }, { name: "next", type: t.internUnion([d, nul]), flags: 0, sym: 0 }]));
    assert.notEqual(t.canonKeyOf(d), t.canonKeyOf(a));
  });
  it("orders recursive union and intersection members by content across registrations", () => {
    function build(reverse) {
      const table = new TypeTable();
      const slots = new Map((reverse ? ["right", "left"] : ["left", "right"]).map((name) => [name, table.reserveSlot()]));
      const left = slots.get("left"), right = slots.get("right");
      const members = reverse ? [right, left] : [left, right];
      const union = table.internUnion(members);
      const intersection = table.internIntersection(members);
      for (const [name, slot] of slots) {
        table.fillSlot(slot, obj([{ name, type: name === "left" ? union : intersection, flags: 0, sym: 0 }]));
      }
      return [union, intersection].map((id) => table.getType(id).members.map((member) => table.canonKeyOf(member)));
    }
    assert.deepEqual(build(false), build(true));
    for (const keys of build(false)) assert.equal(new Set(keys).size, 2);
  });
});

describe("Canonical ordering determinism and declaration order preservation", () => {
  it("produces 100% identical canonical union member order regardless of first-registration LocalTypeId order", () => {
    // Table A registers string first (id=1), then number (id=2), then { a: string } (id=3), then { b: number } (id=4)
    const tableA = new TypeTable();
    const strA = tableA.internString();
    const numA = tableA.internNumber();
    assert.equal(strA < numA, true);
    const obj1A = tableA.internObject({ members: [{ name: "a", type: strA }] });
    const obj2A = tableA.internObject({ members: [{ name: "b", type: numA }] });
    const primUnionA = tableA.internUnion([strA, numA]);
    const compUnionA = tableA.internUnion([obj1A, obj2A, strA, numA]);

    // Table B registers in exact opposite order: number first (id=1), then string (id=2), then { b: number } (id=3), then { a: string } (id=4)
    const tableB = new TypeTable();
    const numB = tableB.internNumber();
    const strB = tableB.internString();
    assert.equal(numB < strB, true);
    const obj2B = tableB.internObject({ members: [{ name: "b", type: numB }] });
    const obj1B = tableB.internObject({ members: [{ name: "a", type: strB }] });
    const primUnionB = tableB.internUnion([strB, numB]);
    const compUnionB = tableB.internUnion([obj2B, numB, obj1B, strB]);

    // 1. Canonical keys of unions are byte-for-byte identical across tables
    assert.equal(tableA.canonKeyOf(primUnionA), tableB.canonKeyOf(primUnionB));
    assert.equal(tableA.canonKeyOf(compUnionA), tableB.canonKeyOf(compUnionB));

    // 2. Resolved member sequence is 100% identical in both tables
    const uEntryA = tableA.getType(primUnionA);
    const uEntryB = tableB.getType(primUnionB);
    assert.equal(uEntryA?.tag, TY_UNION);
    assert.equal(uEntryB?.tag, TY_UNION);
    assert.deepEqual(
      uEntryA.members.map((m) => tableA.getType(m)?.tag),
      [TY_NUMBER, TY_STRING],
    );
    assert.deepEqual(
      uEntryB.members.map((m) => tableB.getType(m)?.tag),
      [TY_NUMBER, TY_STRING],
    );

    const cuA = tableA.getType(compUnionA);
    const cuB = tableB.getType(compUnionB);
    assert.equal(cuA?.tag, TY_UNION);
    assert.equal(cuB?.tag, TY_UNION);
    assert.deepEqual(
      cuA.members.map((m) => tableA.canonKeyOf(m)),
      cuB.members.map((m) => tableB.canonKeyOf(m)),
    );
  });

  it("preserves boundaries between adjacent string fields in canonical tuples", () => {
    const table = new TypeTable();
    const a = table.internEnum("ab", [], "c");
    const b = table.internEnum("a", [], "bc");
    assert.notEqual(table.canonKeyOf(a), table.canonKeyOf(b));
  });

  it("strictly preserves object member declaration order in TypeTable", () => {
    const t = new TypeTable();
    const tNum = t.internNumber();
    const tStr = t.internString();

    const objZA = t.internObject({
      members: [
        { name: "z", type: tNum },
        { name: "a", type: tStr },
      ],
    });
    const objAZ = t.internObject({
      members: [
        { name: "a", type: tStr },
        { name: "z", type: tNum },
      ],
    });

    assert.notEqual(objZA, objAZ);
    const eZA = t.getType(objZA);
    const eAZ = t.getType(objAZ);
    assert.equal(eZA?.tag, TY_OBJECT);
    assert.equal(eAZ?.tag, TY_OBJECT);
    assert.deepEqual(eZA.members.map((m) => m.name), ["z", "a"]);
    assert.deepEqual(eAZ.members.map((m) => m.name), ["a", "z"]);
  });
});

describe("Lean model boundary checker (checkTypeInModel)", () => {
  it("ends on a function type that returns itself, directly or through a callable object", () => {
    const t = new TypeTable();
    const f = t.reserveSlot();
    t.fillSlot(f, t.getType(t.internFunc([{ params: [], returnType: f }])));
    assert.deepEqual(t.checkTypeInModel(f, { stage: "tir", isExplicitTypeSyntax: false }), { ok: true });
    const g = t.reserveSlot();
    t.fillSlot(g, t.getType(t.internFunc([{ params: [{ name: "x", type: g }], returnType: t.internArray(g) }])));
    assert.deepEqual(t.checkTypeInModel(g, { stage: "tir", isExplicitTypeSyntax: false }), { ok: true });
  });

  it("allows inferred numeric/boolean literals, boolean, and string literals, while rejecting explicit numeric/boolean literals, middle-rest tuples, and TIR box(T)", () => {
    const t = new TypeTable();
    const tNum = t.internNumber();
    const tStr = t.internString();
    const tBool = t.internBoolean();

    // 1. `const n = 3` (inferred numeric literal) & inferred boolean literal -> ALLOWED
    const lit3 = t.internLitNumber(3);
    const litTrue = t.internLitBoolean(true);
    const litFalse = t.internLitBoolean(false);
    assert.deepEqual(
      t.checkTypeInModel(lit3, { stage: "tir", isExplicitTypeSyntax: false }),
      { ok: true },
    );
    assert.deepEqual(
      t.checkTypeInModel(litTrue, { stage: "tir", isExplicitTypeSyntax: false }),
      { ok: true },
    );

    // 2. Normalized `boolean` -> ALLOWED in both explicit and inferred positions
    const normalizedBool = t.internUnion([litFalse, litTrue], { normalizeBoolean: true });
    assert.equal(normalizedBool, tBool);
    assert.deepEqual(
      t.checkTypeInModel(normalizedBool, { stage: "tir", isExplicitTypeSyntax: true }),
      { ok: true },
    );

    // 3. Explicit finite string literals `"a" | "b"` & finite template -> ALLOWED
    const strUnion = t.internUnion([t.internLitString("a"), t.internLitString("b")]);
    const finiteTpl = t.internTemplate("k_", [{ type: strUnion, literal: "" }]);
    assert.deepEqual(
      t.checkTypeInModel(strUnion, { stage: "tir", isExplicitTypeSyntax: true }),
      { ok: true },
    );
    assert.deepEqual(
      t.checkTypeInModel(finiteTpl, { stage: "tir", isExplicitTypeSyntax: true }),
      { ok: true },
    );

    // 4. Explicit `type Bit = 0 | 1` -> ALLOWED in explicit type syntax
    const bitUnion = t.internUnion([t.internLitNumber(0), t.internLitNumber(1)]);
    const bitExplicit = t.checkTypeInModel(bitUnion, { stage: "tir", isExplicitTypeSyntax: true });
    assert.deepEqual(bitExplicit, { ok: true });

    const boolExplicit = t.checkTypeInModel(litTrue, { stage: "tir", isExplicitTypeSyntax: true });
    assert.deepEqual(boolExplicit, { ok: true });

    // 5. Tuple layouts: prefix + trailing optional/rest ALLOWED; middle-rest & multi-variadic REJECTED
    const validRestTuple = t.internTuple([
      { kind: TUP_REQ, type: tStr },
      { kind: TUP_REST, type: tNum },
    ], true);
    assert.deepEqual(
      t.checkTypeInModel(validRestTuple, { stage: "tir", isExplicitTypeSyntax: true }),
      { ok: true },
    );

    const middleRestTuple = t.internTuple([
      { kind: TUP_REST, type: tNum },
      { kind: TUP_REQ, type: tStr },
    ], true);
    const midRes = t.checkTypeInModel(middleRestTuple, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(midRes.ok, false);
    if (!midRes.ok) assert.equal(midRes.code, "tuple-middle-rest");

    const multiVarTuple = t.internTuple([
      { kind: TUP_OPT, type: tStr },
      { kind: TUP_REST, type: tNum },
    ], true);
    const multiRes = t.checkTypeInModel(multiVarTuple, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(multiRes.ok, false);
    if (!multiRes.ok) assert.equal(multiRes.code, "tuple-multi-variadic");

    // 6. `box(number)`: REJECTED in TIR, ALLOWED in HIR
    const boxNum = t.internBox(tNum);
    const boxTir = t.checkTypeInModel(boxNum, { stage: "tir", isExplicitTypeSyntax: false });
    assert.equal(boxTir.ok, false);
    if (!boxTir.ok) assert.equal(boxTir.code, "box-in-tir");

    assert.deepEqual(
      t.checkTypeInModel(boxNum, { stage: "hir", isExplicitTypeSyntax: false }),
      { ok: true },
    );

    // 7. Other model boundaries: `{}`, infinite template, mixed dict + members, object intersection
    const emptyTop = t.internEmptyNonNullishObject();
    const emptyRes = t.checkTypeInModel(emptyTop, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.code, "empty-object-top-type");

    const infTpl = t.internTemplate("id_", [{ type: tStr, literal: "" }]);
    const infRes = t.checkTypeInModel(infTpl, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(infRes.ok, false);
    if (!infRes.ok) assert.equal(infRes.code, "template-infinite-domain");

    const mixedDict = t.internObject({
      members: [{ name: "id", type: tStr }],
      stringIndex: { valueType: tStr, readonly: false },
    });
    // named members next to a string index signature are in the model (one object representation)
    const mixedRes = t.checkTypeInModel(mixedDict, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(mixedRes.ok, true);

    const objMerge = t.internIntersection([
      t.internObject({ members: [{ name: "a", type: tNum }] }),
      t.internObject({ members: [{ name: "b", type: tStr }] }),
    ]);
    const mergeRes = t.checkTypeInModel(objMerge, { stage: "tir", isExplicitTypeSyntax: true });
    assert.equal(mergeRes.ok, false);
    if (!mergeRes.ok) assert.equal(mergeRes.code, "intersection-object-merge");
  });
});

describe("Lean Subtype relation (subtype.gen.ts) and classifyConvert", () => {
  it("handles primitives, literals, templates, unions, intersections, object keyword, and tparam bounds", () => {
    const t = new TypeTable();
    const tNever = t.internNever();
    const tUnk = t.internUnknown();
    const tVoid = t.internVoid();
    const tUndef = t.internUndefined();
    const tNull = t.internNull();
    const tNum = t.internNumber();
    const tStr = t.internString();
    const tBool = t.internBoolean();
    const tObjKw = t.internObjectKeyword();

    // Bottom, top, reflexivity, void/undefined
    assert.equal(isSubtypeOf(t, tNever, tNum), true);
    assert.equal(isSubtypeOf(t, tNum, tUnk), true);
    assert.equal(isSubtypeOf(t, tNum, tNum), true);
    assert.equal(isSubtypeOf(t, tUndef, tVoid), true);
    assert.equal(isSubtypeOf(t, tVoid, tUndef), false);

    // Literals & finite template expansion
    const litA1 = t.internLitString("a1");
    const litA2 = t.internLitString("a2");
    const litA3 = t.internLitString("a3");
    const digits = t.internUnion([t.internLitString("1"), t.internLitString("2")]);
    const tpl = t.internTemplate("a", [{ type: digits, literal: "" }]);
    const targetSet = t.internUnion([litA1, litA2, litA3]);

    assert.equal(isSubtypeOf(t, litA1, tStr), true);
    assert.equal(isSubtypeOf(t, litA1, tpl), true);
    assert.equal(isSubtypeOf(t, litA3, tpl), false);
    assert.equal(isSubtypeOf(t, tpl, targetSet), true);
    assert.equal(isSubtypeOf(t, tpl, t.internUnion([litA1])), false);

    // Unions & domain intersections (TypeDomains.lean)
    const strOrNum = t.internUnion([tStr, tNum]);
    const numOrBool = t.internUnion([tNum, tBool]);
    assert.equal(isSubtypeOf(t, strOrNum, t.internUnion([tBool, tNum, tStr])), true);
    const domainMeet = t.internIntersection([strOrNum, numOrBool]);
    assert.equal(isSubtypeOf(t, domainMeet, tNum), true);
    assert.equal(isSubtypeOf(t, domainMeet, tStr), false);

    // `object` keyword excludes null & primitives, admits arrays/functions/objects
    assert.equal(isSubtypeOf(t, tNull, tObjKw), false);
    assert.equal(isSubtypeOf(t, tNum, tObjKw), false);
    assert.equal(isSubtypeOf(t, litA1, tObjKw), false);
    assert.equal(isSubtypeOf(t, t.internArray(tNum), tObjKw), true);
    assert.equal(isSubtypeOf(t, t.internFunc([{ params: [], returnType: tVoid }]), tObjKw), true);

    // Type parameter upper-bound transitivity
    const owner = makeDefKey(MOD_APP, "fn");
    const tp = t.internTParam(owner, 0, "T", strOrNum);
    assert.equal(isSubtypeOf(t, tp, t.internUnion([tStr, tNum, tNull])), true);
    assert.equal(isSubtypeOf(t, tp, tStr), false);

    // classifyConvert
    assert.equal(classifyConvert(t, tNum, tNum), "noop");
    assert.equal(classifyConvert(t, litA1, tStr), "widen");
    assert.equal(classifyConvert(t, tStr, strOrNum), "widen");
    assert.equal(classifyConvert(t, strOrNum, tStr), "check");
    assert.equal(classifyConvert(t, tUnk, tNum), "check");
  });

  it("handles nominal class inheritance, readonly vs writable object variance, tuples/arrays, functions, and recursive types", () => {
    const t = new TypeTable();
    const tNum = t.internNumber();
    const tStr = t.internString();
    const tVoid = t.internVoid();
    const tNull = t.internNull();
    const tUndef = t.internUndefined();

    const defAnimal = makeDefKey(MOD_LIB, "Animal");
    const defDog = makeDefKey(MOD_LIB, "Dog");
    const defCat = makeDefKey(MOD_LIB, "Cat");
    const defBox = makeDefKey(MOD_LIB, "Box");
    const defRoBox = makeDefKey(MOD_LIB, "ReadonlyBox");
    const defNamed = makeDefKey(MOD_LIB, "Named");

    const clsAnimal = t.internClass(defAnimal);
    const clsDog = t.internClass(defDog);
    const clsCat = t.internClass(defCat);

    const namedStruct = t.internObject({
      members: [{ name: "name", type: tStr, flags: MEM_READONLY }],
    });
    const ifaceNamed = t.internIface(defNamed);

    const ctx = createTableContext(t, {
      isSubclassOf: (sub, sup) => sub === defDog && sup === defAnimal,
      getTypeParamVariance: (def) => (def === defRoBox ? "covariant" : "invariant"),
      expandIface: (def) => (def === defNamed ? namedStruct : undefined),
      expandNominalStructure: (def) =>
        def === defDog || def === defAnimal ? namedStruct : def === defNamed ? namedStruct : undefined,
    });

    // Nominal class inheritance & type argument variance
    assert.equal(isSubtypeOf(ctx, clsDog, clsAnimal), true);
    assert.equal(isSubtypeOf(ctx, clsAnimal, clsDog), false);
    assert.equal(isSubtypeOf(ctx, clsDog, clsCat), false);
    assert.equal(isSubtypeOf(ctx, clsDog, ifaceNamed), true);
    assert.equal(isSubtypeOf(ctx, namedStruct, clsAnimal), false);

    const boxDog = t.internClass(defBox, [clsDog]);
    const boxAnimal = t.internClass(defBox, [clsAnimal]);
    assert.equal(isSubtypeOf(ctx, boxDog, boxAnimal), false); // mutable Box<T> is invariant

    const roBoxDog = t.internClass(defRoBox, [clsDog]);
    const roBoxAnimal = t.internClass(defRoBox, [clsAnimal]);
    assert.equal(isSubtypeOf(ctx, roBoxDog, roBoxAnimal), true); // ReadonlyBox<T> is covariant

    // Structural object width & depth variance + optional properties
    const writableDogHolder = t.internObject({
      members: [
        { name: "pet", type: clsDog },
        { name: "extra", type: tNum },
      ],
    });
    const writableAnimalHolder = t.internObject({
      members: [{ name: "pet", type: clsAnimal }],
    });
    const readonlyAnimalHolder = t.internObject({
      members: [{ name: "pet", type: clsAnimal, flags: MEM_READONLY }],
    });

    assert.equal(isSubtypeOf(ctx, writableDogHolder, readonlyAnimalHolder), true);
    assert.equal(isSubtypeOf(ctx, writableDogHolder, writableAnimalHolder), false);
    assert.equal(isSubtypeOf(ctx, readonlyAnimalHolder, writableAnimalHolder), false);

    const withOptNum = t.internObject({
      members: [{ name: "count", type: tNum, flags: MEM_OPTIONAL }],
    });
    const withNumOrUndef = t.internObject({
      members: [{ name: "count", type: t.internUnion([tNum, tUndef]) }],
    });
    assert.equal(isSubtypeOf(ctx, withNumOrUndef, withOptNum), true);
    assert.equal(isSubtypeOf(ctx, withOptNum, withNumOrUndef), false);

    // Tuples & Arrays
    const roDogTuple = t.internTuple([{ kind: TUP_REQ, type: clsDog }, { kind: TUP_REQ, type: clsDog }], true);
    const roAnimalTuple = t.internTuple([
      { kind: TUP_REQ, type: clsAnimal },
      { kind: TUP_REQ, type: clsAnimal },
      { kind: TUP_OPT, type: tStr },
    ], true);
    const roAnimalArr = t.internArray(clsAnimal, true);
    const mutAnimalArr = t.internArray(clsAnimal, false);

    assert.equal(isSubtypeOf(ctx, roDogTuple, roAnimalTuple), true);
    assert.equal(isSubtypeOf(ctx, roDogTuple, roAnimalArr), true);
    assert.equal(isSubtypeOf(ctx, roDogTuple, mutAnimalArr), false);

    // Functions: contravariant params, covariant return, void callback rule, optional/rest params
    const fnTakeAnimalRetDog = t.internFunc([{ params: [{ type: clsAnimal }], returnType: clsDog }]);
    const fnTakeDogRetAnimal = t.internFunc([{ params: [{ type: clsDog }], returnType: clsAnimal }]);
    const fnTakeDogRetVoid = t.internFunc([{ params: [{ type: clsDog }], returnType: tVoid }]);
    assert.equal(isSubtypeOf(ctx, fnTakeAnimalRetDog, fnTakeDogRetAnimal), true);
    assert.equal(isSubtypeOf(ctx, fnTakeDogRetAnimal, fnTakeAnimalRetDog), false);
    assert.equal(isSubtypeOf(ctx, fnTakeAnimalRetDog, fnTakeDogRetVoid), true);

    // Model M-Open: non-rest targets allow arbitrary trailing args (preserving `() => R <: (x: T) => R`),
    // so `(...xs: number[]) => number <: (a: number, b: number) => number` is unsound (extra args reach `xs`),
    // while `(...xs: unknown[]) => number <: (a: number, b: number) => number` and rest-to-rest widening are sound.
    const fnVariadicNum = t.internFunc([{ params: [{ type: t.internArray(tNum), rest: true }], returnType: tNum }]);
    const fnVariadicUnk = t.internFunc([{ params: [{ type: t.internArray(t.internUnknown()), rest: true }], returnType: tNum }]);
    const fnVariadicNumStr = t.internFunc([{ params: [{ type: t.internArray(t.internUnion([tNum, tStr])), rest: true }], returnType: tNum }]);
    const fnBinary = t.internFunc([{ params: [{ type: tNum }, { type: tNum }], returnType: tNum }]);
    const fnNumPlusRest = t.internFunc([{ params: [{ type: tNum }, { type: t.internArray(tNum), rest: true }], returnType: tNum }]);
    assert.equal(isSubtypeOf(ctx, fnVariadicUnk, fnBinary), true);
    assert.equal(isSubtypeOf(ctx, fnVariadicNumStr, fnNumPlusRest), true);
    assert.equal(isSubtypeOf(ctx, fnVariadicNum, fnBinary), false);
    assert.equal(isSubtypeOf(ctx, fnBinary, fnVariadicNum), false);

    // Coinductive recursive tree subtyping: ReadonlyTree<Dog> <: ReadonlyTree<Animal>, WritableTree<Dog> !</: WritableTree<Animal>
    const dogTreeSlot = t.reserveSlot();
    const dogChildren = t.internArray(dogTreeSlot, true);
    t.fillSlot(dogTreeSlot, {
      tag: TY_UNION,
      members: [
        tNull,
        t.internObject({
          members: [
            { name: "val", type: clsDog, flags: MEM_READONLY },
            { name: "children", type: dogChildren, flags: MEM_READONLY },
          ],
        }),
      ],
    });

    const animalTreeSlot = t.reserveSlot();
    const animalChildren = t.internArray(animalTreeSlot, true);
    t.fillSlot(animalTreeSlot, {
      tag: TY_UNION,
      members: [
        tNull,
        t.internObject({
          members: [
            { name: "val", type: clsAnimal, flags: MEM_READONLY },
            { name: "children", type: animalChildren, flags: MEM_READONLY },
          ],
        }),
      ],
    });

    assert.equal(isSubtypeOf(ctx, dogTreeSlot, animalTreeSlot), true);
    assert.equal(isSubtypeOf(ctx, animalTreeSlot, dogTreeSlot), false);
    assert.equal(classifyConvert(ctx, dogTreeSlot, animalTreeSlot), "widen");
    assert.equal(classifyConvert(ctx, animalTreeSlot, dogTreeSlot), "check");
  });
});

describe("TY_FUNC without thisType, TY_OBJECT callSignatures + index rejection", () => {
  it("keeps TY_FUNC 100% isomorphic to Lean Ty.arrow (no thisType) and supports callable TY_OBJECT compound components while rejecting callable objects with index signatures", () => {
    const t = new TypeTable();
    const tStr = t.internString();
    const tNum = t.internNumber();
    const tProps = t.internObject({ members: [{ name: "label", type: tStr }] });
    const tGProps = t.internObject({ members: [{ name: "gap", type: tNum }] });
    const tVNode = t.internObject({ members: [{ name: "tag", type: tStr }] });

    const tGroupFn = t.internFunc([{ params: [{ name: "gp", type: tGProps }], returnType: tVNode }]);
    const tPlainButtonFn = t.internFunc([{ params: [{ name: "p", type: tProps }], returnType: tVNode }]);
    const fnEntry = t.getType(tPlainButtonFn);
    assert.equal(fnEntry?.tag, TY_FUNC);
    assert.equal("thisType" in fnEntry, false);
    assert.equal(fnEntry.signatures[0].thisType, 0);

    // Compound component Button: callable + fixed static property Group
    const tButtonComp = t.internObject({
      members: [{ name: "Group", type: tGroupFn }],
      callSignatures: [{ params: [{ name: "props", type: tProps }], returnType: tVNode }],
    });
    const tPureCallableObj = t.internObject({
      members: [],
      callSignatures: [{ params: [{ name: "props", type: tProps }], returnType: tVNode }],
    });
    const tHasGroupShape = t.internObject({
      members: [{ name: "Group", type: tGroupFn }],
    });

    // Round-trip serialization & canonical key stability
    const restored = TypeTable.fromWords(t.toWords());
    assert.deepEqual(restored.getType(tButtonComp), t.getType(tButtonComp));
    assert.equal(restored.canonKeyOf(tButtonComp), t.canonKeyOf(tButtonComp));
    assert.notEqual(t.canonKeyOf(tButtonComp), t.canonKeyOf(tHasGroupShape));

    // Subtyping: Button <: (props: Props) => VNode, Button <: { Group }, TY_FUNC <: pure callable TY_OBJECT
    assert.equal(isSubtypeOf(t, tButtonComp, tPlainButtonFn), true);
    assert.equal(isSubtypeOf(t, tButtonComp, tHasGroupShape), true);
    assert.equal(isSubtypeOf(t, tPlainButtonFn, tButtonComp), false);
    assert.equal(isSubtypeOf(t, tPlainButtonFn, tPureCallableObj), true);
    assert.equal(isSubtypeOf(t, tPureCallableObj, tPlainButtonFn), true);

    // Valid callable TY_OBJECT passes checkTypeInModel in both TIR and HIR
    assert.equal(t.checkTypeInModel(tButtonComp, { stage: "tir" }).ok, true);
    assert.equal(t.checkTypeInModel(tButtonComp, { stage: "hir" }).ok, true);

    // Callable TY_OBJECT with stringIndex or numberIndex is rejected as model violation
    const tBadCallableStrDict = t.internObject({
      members: [],
      callSignatures: [{ params: [], returnType: tNum }],
      stringIndex: { valueType: tNum, readonly: false },
    });
    const tBadCallableNumDict = t.internObject({
      members: [],
      callSignatures: [{ params: [], returnType: tNum }],
      numberIndex: { valueType: tStr, readonly: true },
    });
    const badRes1 = t.checkTypeInModel(tBadCallableStrDict, { stage: "tir" });
    const badRes2 = t.checkTypeInModel(tBadCallableNumDict, { stage: "hir" });
    assert.equal(badRes1.ok, false);
    assert.equal(badRes1.code, "callable-object-with-index");
    assert.equal(badRes2.ok, false);
    assert.equal(badRes2.code, "callable-object-with-index");
  });
});

describe("TY_OBJECT constructSignatures (new (...) => T, typeof C)", () => {
  const mod = makeModuleKey("app", "ctor.ts");
  const defA = makeDefKey(mod, "A");
  const defB = makeDefKey(mod, "B");
  const build = () => {
    const t = new TypeTable();
    const tNum = t.internNumber();
    const tStr = t.internString();
    const tA = t.internClass(defA);
    const tB = t.internClass(defB); // B extends A
    const ctx = createTableContext(t, { isSubclassOf: (sub, sup) => sub === sup || (sub === defB && sup === defA) });
    const ctor = (params, ret, flags) =>
      t.internObject({ members: [], constructSignatures: [{ params, returnType: ret }], ...(flags !== undefined ? { flags } : {}) });
    return { t, tNum, tStr, tA, tB, ctx, ctor };
  };

  it("derives OBJ_FLAG_HAS_CTORS, round-trips words, and leaves words / canonical keys of signature-free objects unchanged", () => {
    const { t, tNum, tA, ctor } = build();
    const newA = ctor([{ name: "n", type: tNum }], tA);
    const typeofA = ctor([{ name: "n", type: tNum }], tA, OBJ_FLAG_CLASS_CTOR);
    assert.equal(t.getType(newA).flags, OBJ_FLAG_HAS_CTORS);
    assert.equal(t.getType(typeofA).flags, OBJ_FLAG_HAS_CTORS | OBJ_FLAG_CLASS_CTOR);
    assert.notEqual(newA, typeofA);
    assert.notEqual(t.canonKeyOf(newA), t.canonKeyOf(typeofA));
    // a stray HAS_CTORS bit without signatures is normalized away: same entry as the plain object
    const plain = t.internObject({ members: [{ name: "x", type: tNum }] });
    assert.equal(t.internObject({ members: [{ name: "x", type: tNum }], flags: OBJ_FLAG_HAS_CTORS }), plain);
    assert.equal(t.internObject({ members: [{ name: "x", type: tNum }], constructSignatures: [] }), plain);
    // same construct signature as a call signature is a different type
    const callA = t.internObject({ members: [], callSignatures: [{ params: [{ name: "n", type: tNum }], returnType: tA }] });
    assert.notEqual(t.canonKeyOf(callA), t.canonKeyOf(newA));

    const restored = TypeTable.fromWords(t.toWords());
    for (const id of [newA, typeofA, plain, callA]) {
      assert.deepEqual(restored.getType(id), t.getType(id));
      assert.equal(restored.canonKeyOf(id), t.canonKeyOf(id));
    }
    // empty construct signatures write the same words as none (no flag, no extra signature list)
    const wordsOf = (withEmpty) => {
      const tt = new TypeTable();
      tt.internObject({
        members: [{ name: "x", type: tt.internNumber() }],
        callSignatures: [{ params: [], returnType: tt.internString() }],
        ...(withEmpty ? { constructSignatures: [] } : {}),
      });
      return Array.from(tt.toWords());
    };
    assert.deepEqual(wordsOf(true), wordsOf(false));
    assert.equal(t.checkTypeInModel(typeofA, { stage: "tir" }).ok, true);
  });

  it("subtyping: construct signatures match contravariant in parameters and covariant in the result; functions and instances are not constructors", () => {
    const { t, tNum, tStr, tA, tB, ctx, ctor } = build();
    const newA = ctor([{ name: "n", type: tNum }], tA);
    const newB = ctor([{ name: "n", type: tNum }], tB);
    const typeofB = ctor([{ name: "n", type: tNum }], tB, OBJ_FLAG_CLASS_CTOR);
    const newA0 = ctor([], tA);
    const newAStr = ctor([{ name: "s", type: tStr }], tA);
    // typeof B <: new (n) => B <: new (n) => A (result covariant)
    assert.equal(isSubtypeOf(ctx, typeofB, newB), true);
    assert.equal(isSubtypeOf(ctx, typeofB, newA), true);
    assert.equal(isSubtypeOf(ctx, newB, newA), true);
    assert.equal(isSubtypeOf(ctx, newA, newB), false);
    // fewer parameters fit (formal: a subclass constructor taking fewer arguments), other parameter types do not
    assert.equal(isSubtypeOf(ctx, newA0, newA), true);
    assert.equal(isSubtypeOf(ctx, newAStr, newA), false);
    // a plain function or a call signature is not a constructor, and a constructor is not callable
    const fnA = t.internFunc([{ params: [{ name: "n", type: tNum }], returnType: tA }]);
    const callA = t.internObject({ members: [], callSignatures: [{ params: [{ name: "n", type: tNum }], returnType: tA }] });
    assert.equal(isSubtypeOf(ctx, fnA, newA), false);
    assert.equal(isSubtypeOf(ctx, callA, newA), false);
    assert.equal(isSubtypeOf(ctx, newA, fnA), false);
    assert.equal(isSubtypeOf(ctx, newA, callA), false);
    // an instance is not its constructor (class -> structural object has no construct signature)
    assert.equal(isSubtypeOf(ctx, tA, newA), false);
    // a union of constructors flows to a constructor type when every arm does (ConstructorUnion.lean)
    const unionAB = t.internUnion([newA, newB]);
    assert.equal(isSubtypeOf(ctx, unionAB, newA), true);
    assert.equal(isSubtypeOf(ctx, unionAB, newB), false);
    // both are objects; constructors narrow with typeof "function"
    assert.equal(isSubtypeOf(ctx, newA, t.internObjectKeyword()), true);
  });

  it("the model rejects a constructable dictionary", () => {
    const { t, tNum, tA } = build();
    const bad = t.internObject({ members: [], constructSignatures: [{ params: [], returnType: tA }], stringIndex: { valueType: tNum, readonly: false } });
    const r = t.checkTypeInModel(bad, { stage: "tir" });
    assert.equal(r.ok, false);
    assert.equal(r.code, "callable-object-with-index");
  });
});

describe("splitF64 / joinF64 (hir/tree/ops.ts, pure bit arithmetic)", () => {
  it("matches the little-endian IEEE-754 words of a DataView bit-for-bit and round-trips", async () => {
    const { splitF64, joinF64 } = await import("../src/hir/tree/ops.ts");
    const dv = new DataView(new ArrayBuffer(8));
    const check = (v) => {
      dv.setFloat64(0, v, true);
      const s = splitF64(v);
      assert.deepEqual([s.lo, s.hi], [dv.getInt32(0, true), dv.getInt32(4, true)], `split ${v}`);
      assert.ok(Object.is(joinF64(s.lo, s.hi), v), `join ${v}`);
    };
    for (const v of [0, -0, 1, -1, 0.1, 1 / 3, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE,
      Number.MIN_VALUE, -Number.MIN_VALUE, 2.2250738585072014e-308, 2.225073858507201e-308, 2 ** 53 + 2, 2 ** -1023, 2 ** 1023]) {
      check(v);
    }
    const bits = new DataView(new ArrayBuffer(8));
    let seed = 0x9e3779b9;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let i = 0; i < 20000; i++) {
      bits.setUint32(0, rnd());
      bits.setUint32(4, rnd());
      const v = bits.getFloat64(0);
      if (v === v) check(v);
    }
    const nan = splitF64(NaN);
    assert.deepEqual([nan.lo, nan.hi], [0, 0x7ff80000]);
    assert.ok(Number.isNaN(joinF64(nan.lo, nan.hi)));
  });
});

it("model checking visits a shared DAG once per polymorphic state and rejects invalid IDs", () => {
  const t = new TypeTable();
  let child = t.internNumber();
  for (let i = 0; i < 40; i++) child = t.internObject({ members: [{ name: "a", type: child }, { name: "b", type: child }] });
  assert.deepEqual(t.checkTypeInModel(child, { stage: "hir" }), { ok: true });
  for (const id of [-1, 0, t.size + 100]) assert.equal(t.checkTypeInModel(id, { stage: "hir" }).code, "invalid-type-id");
  const box = t.internBox(t.internNumber());
  assert.equal(t.checkTypeInModel(box, { stage: "hir" }).ok, true);
  assert.equal(t.checkTypeInModel(box, { stage: "tir" }).code, "box-in-tir");
});

it("subtyping memoizes shared acyclic proofs within one query", () => {
  const t = new TypeTable();
  let sub = t.internNumber(), sup = t.internUnknown();
  for (let i = 0; i < 18; i++) {
    sub = t.internObject({ members: [{ name: "a", flags: MEM_READONLY, type: sub }, { name: "b", flags: MEM_READONLY, type: sub }] });
    sup = t.internObject({ members: [{ name: "a", flags: MEM_READONLY, type: sup }, { name: "b", flags: MEM_READONLY, type: sup }] });
  }
  let reads = 0;
  const ctx = { getType(id) { reads++; return t.getType(id); } };
  assert.equal(isSubtypeOf(ctx, sub, sup), true);
  assert.ok(reads < 1000, `shared DAG took ${reads} reads`);
  assert.equal(isSubtypeOf(ctx, sup, sub), false);
});

it("undefined is a value of (string | undefined) & (number | undefined) when both arms share the undefined entry", () => {
  // The handwritten admitsUndefined shared its `seen` set across intersection arms, so the second arm's visit of
  // the shared `undefined` id answered false. The generated rules track the path instead: a function taking
  // `(x: (string | undefined) & (number | undefined))` fits `(x?: never)` (slotCompatible calls admitsUndefined on
  // the intersection), while `(x: (string | undefined) & number)` does not.
  const entries = [
    undefined,
    { tag: TY_UNDEFINED },
    { tag: TY_STRING },
    { tag: TY_NUMBER },
    { tag: TY_UNION, members: [2, 1] },
    { tag: TY_UNION, members: [3, 1] },
    { tag: TY_INTERSECTION, members: [4, 5] },
    { tag: TY_NEVER },
    { tag: TY_VOID },
    { tag: TY_FUNC, signatures: [{ typeParams: [], params: [{ type: 6, optional: false, rest: false }], returnType: 8, thisType: 0 }] },
    { tag: TY_FUNC, signatures: [{ typeParams: [], params: [{ type: 7, optional: true, rest: false }], returnType: 8, thisType: 0 }] },
    { tag: TY_INTERSECTION, members: [4, 3] },
    { tag: TY_FUNC, signatures: [{ typeParams: [], params: [{ type: 11, optional: false, rest: false }], returnType: 8, thisType: 0 }] },
  ];
  const ctx = { getType: (id) => entries[id] };
  assert.equal(isSubtypeOf(ctx, 9, 10), true);
  assert.equal(isSubtypeOf(ctx, 12, 10), false);
});

describe("Type-table normalization (lone surrogates, settled recursive sets, NaN)", () => {
  const obj = (members) => ({ tag: TY_OBJECT, members, callSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 });
  const next = (type) => obj([{ name: "next", type, flags: 0, sym: 0 }]);
  /** every TY_UNION / TY_INTERSECTION of the table has at least two members */
  const assertSetsHaveTwo = (t) => {
    for (let id = 1; id <= t.size; id++) {
      const e = t.getType(id);
      if (e?.tag === TY_UNION || e?.tag === TY_INTERSECTION) assert.ok(e.members.length >= 2, `entry ${id}: ${JSON.stringify(e)}`);
    }
  };
  const checkerTypes = async (source) => {
    const out = await compileSource(source, {});
    assert.ok(out.ok, JSON.stringify(out.diagnostics));
    return [...out.tirModules].find(([m]) => m.endsWith("main.ts"))[1].types;
  };

  it("lone surrogates key by their UTF-16 code units (same vectors as Go TestLithWtf8CanonKeys)", () => {
    const t = new TypeTable();
    for (const [text, key, hi, lo] of [
      ["\ud800", "2,12,1,1,1,55296,0,3,12,1,0", 426804266, 3117776572],
      ["\ud801", "2,12,1,1,1,55297,0,3,12,1,0", 262485480, 3395213508],
      ["\udc00", "2,12,1,1,1,56320,0,3,12,1,0", 1673809915, 4181755217],
      ["a\ud800b", "2,12,1,1,3,97,55296,98,0,3,12,1,0", 2032439319, 1485344007],
      ["\ufffd", "2,12,1,1,1,65533,0,3,12,1,0", 4016640435, 2255419992],
      ["\ud83d\ude00", "2,12,1,1,2,55357,56832,0,3,12,1,0", 2733884744, 1763179000],
    ]) {
      const id = t.internLitString(text);
      assert.equal(t.canonKeyOf(id), key);
      assert.deepEqual(t.cachedCanonKey(id).hash, { hi, lo });
    }
    const a = t.internLitString("\ud800");
    const b = t.internLitString("\ud801");
    assert.notEqual(t.canonKeyOf(a), t.canonKeyOf(b));
    const u = t.getType(t.internUnion([b, a]));
    assert.equal(u.tag, TY_UNION);
    assert.equal(u.members.length, 2);
    assert.equal(t.getType(t.internUnion([a, t.internLitString("\ufffd")])).tag, TY_UNION, "a lone surrogate is not U+FFFD");
    // WTF-8 round trip keeps the lone surrogates apart
    const back = TypeTable.fromWords(t.toWords());
    assert.equal(back.canonKeyOf(a), t.canonKeyOf(a));
    assert.equal(back.canonKeyOf(b), t.canonKeyOf(b));
  });

  it("real checker keeps \"\\ud800\" | \"\\ud801\" a two-member union, in the TS side's member order", async (t) => {
    const types = await checkerTypes('export function f(x: "\\ud800" | "\\ud801" | "\\ufffd"): string { return x; }\n');
    const unions = [];
    for (let id = 1; id <= types.size; id++) {
      const e = types.getType(id);
      if (e.tag === TY_UNION) unions.push([id, e.members.map((m) => types.getType(m).lit?.value)]);
    }
    assert.deepEqual(unions.map(([, v]) => v.toSorted()), [["\ud800", "\ud801", "\ufffd"]], JSON.stringify(unions));
    const [id] = unions[0];
    assert.equal(types.internUnion(types.getType(id).members.toReversed()), id, "Go and TS order the members alike");
  });

  it("a recursive union whose members become one type once the cycle closes settles to that member", () => {
    const t = new TypeTable();
    const a = t.reserveSlot();
    const b = t.reserveSlot();
    const u = t.internUnion([a, b]);
    for (const id of [a, b]) t.fillSlot(id, next(u));
    assertSetsHaveTwo(t);
    assert.equal(t.getType(u).tag, TY_OBJECT);
    assert.equal(t.canonKeyOf(b), t.canonKeyOf(a));
    const loop = new TypeTable();
    const self = loop.reserveSlot();
    loop.fillSlot(self, next(self));
    assert.equal(t.canonKeyOf(u), loop.canonKeyOf(self), "u is the one-entry loop { next: u }");
    // the cycle stays closed through the same ids, and the table round-trips
    assert.equal(t.getType(u).members[0].type, u);
    const back = TypeTable.fromWords(t.toWords());
    assert.equal(back.canonKeyOf(u), t.canonKeyOf(u));
    // interning the settled shape again finds an existing entry, never a set
    const again = t.internUnion([a, b]);
    assert.notEqual(t.getType(again).tag, TY_UNION);
  });

  it("intersections settle, and one collapse that makes other members equal runs to a fixpoint", () => {
    const t = new TypeTable();
    const a = t.reserveSlot();
    const b = t.reserveSlot();
    const i = t.internIntersection([a, b]);
    for (const id of [a, b]) t.fillSlot(id, next(i));
    assertSetsHaveTwo(t);
    assert.equal(t.getType(i).tag, TY_OBJECT);

    // u = a | b, v = c | d with a = { next: u }, b = { next: v }, c = { next: u }, d = { next: v }: a ~ b only once
    // u ~ v. Both settle against the same keys (one round), whatever order the slots were made and filled in.
    const roles = (order) => {
      const s = new TypeTable();
      const slot = {};
      for (const r of order) slot[r] = s.reserveSlot();
      const set = { u: s.internUnion([slot.a, slot.b]), v: s.internUnion([slot.c, slot.d]) };
      const target = { a: "u", b: "v", c: "u", d: "v" };
      for (const r of order) s.fillSlot(slot[r], next(set[target[r]]));
      assertSetsHaveTwo(s);
      assert.equal(s.getType(set.u).tag, TY_OBJECT);
      assert.equal(s.getType(set.v).tag, TY_OBJECT);
      return ["a", "b", "c", "d"].map((r) => s.canonKeyOf(slot[r])).concat([s.canonKeyOf(set.u), s.canonKeyOf(set.v)]);
    };
    assert.deepEqual(roles(["d", "c", "b", "a"]), roles(["a", "b", "c", "d"]));

    // a set that settles to a single member that is itself a set takes that set's members
    const w = new TypeTable();
    const str = w.internString();
    const num = w.internNumber();
    const x = w.reserveSlot();
    const y = w.reserveSlot();
    const inner = w.internUnion([x, str, num]);
    const outer = w.internUnion([y, inner]);
    w.fillSlot(x, next(outer));
    w.fillSlot(y, next(outer));
    assertSetsHaveTwo(w);
    assert.equal(w.getType(outer).tag, TY_UNION);
  });

  it("real checker settles `type U = { n: U } | { n: V }; type V = { n: U } | { n: V }` (Go TestLithRecursiveSetSettles)", async (t) => {
    const types = await checkerTypes(
      "type U = { n: U } | { n: V };\ntype V = { n: U } | { n: V };\nexport function f(x: U, y: V): U { return x.n === y ? y : x; }\n");
    assertSetsHaveTwo(types);
  });

  it("any NaN interns as the canonical quiet NaN (Go TestLithNaNCanonWords)", () => {
    const t = new TypeTable();
    const nan = t.internLitNumber(NaN);
    const bits = new BigUint64Array([0x7ff8000000000001n, 0xfff8000000000000n, 0xffffffffffffffffn]);
    for (const v of new Float64Array(bits.buffer)) assert.equal(t.internLitNumber(v), nan);
    const words = t.toWords();
    const at = words.indexOf(TY_LIT, 4);
    assert.deepEqual([...words.subarray(at, at + 4)], [TY_LIT, LIT_NUMBER, 0, 0x7ff80000]);
    assert.notEqual(t.internLitNumber(-0), t.internLitNumber(0));
  });

  it("recursive/deferred unions fold true | false -> boolean upon settleSet cycle closure", () => {
    const t = new TypeTable();
    const sTrue = t.reserveSlot();
    const sFalse = t.reserveSlot();
    const uBool = t.internUnion([sTrue, sFalse]);
    const uBoolOrStr = t.internUnion([sTrue, t.internString(), sFalse]);
    t.fillSlot(sTrue, { tag: TY_LIT, lit: { kind: LIT_BOOLEAN, value: true } });
    t.fillSlot(sFalse, { tag: TY_LIT, lit: { kind: LIT_BOOLEAN, value: false } });
    assert.deepEqual(t.getType(uBool), { tag: TY_BOOLEAN });
    const mixed = t.getType(uBoolOrStr);
    assert.equal(mixed?.tag, TY_UNION);
    assert.deepEqual(mixed.members, [t.internBoolean(), t.internString()]);
  });
});

describe("per-signature thisType and overload-disambiguated TY_TPARAM", () => {
  it("carries thisType per FuncSig on both TY_FUNC overloads and TY_OBJECT callSignatures across wire & subtyping", () => {
    const t = new TypeTable();
    const tStr = t.internString();
    const tNum = t.internNumber();
    const tVoid = t.internVoid();
    const tAnimal = t.internObject({ members: [{ name: "kind", type: tStr }] });
    const tDog = t.internObject({ members: [{ name: "kind", type: tStr }, { name: "bark", type: tNum }] });

    const fnHeteroThis = t.internFunc([
      { params: [{ name: "x", type: tStr }], returnType: tVoid, thisType: tAnimal },
      { params: [{ name: "x", type: tNum }], returnType: tVoid, thisType: 0 },
    ]);
    const fnDogAndBare = t.internFunc([
      { params: [{ name: "x", type: tStr }], returnType: tVoid, thisType: tDog },
      { params: [{ name: "x", type: tNum }], returnType: tVoid, thisType: 0 },
    ]);
    const fnOnlyDogThis = t.internFunc([
      { params: [{ name: "x", type: tStr }], returnType: tVoid, thisType: tDog },
      { params: [{ name: "x", type: tNum }], returnType: tVoid, thisType: tDog },
    ]);
    const objDogAndBare = t.internObject({
      members: [],
      callSignatures: [
        { params: [{ name: "x", type: tStr }], returnType: tVoid, thisType: tDog },
        { params: [{ name: "x", type: tNum }], returnType: tVoid, thisType: 0 },
      ],
    });

    const restored = TypeTable.fromWords(t.toWords());
    assert.deepEqual(restored.getType(fnHeteroThis), t.getType(fnHeteroThis));
    assert.deepEqual(restored.getType(objDogAndBare), t.getType(objDogAndBare));
    assert.notEqual(t.canonKeyOf(fnHeteroThis), t.canonKeyOf(fnDogAndBare));

    // Contravariant `this` per signature: `this: Animal` covers `this: Dog`, while `this: Dog` does not cover bare `this: 0`.
    assert.equal(isSubtypeOf(t, fnHeteroThis, fnDogAndBare), true);
    assert.equal(isSubtypeOf(t, fnDogAndBare, fnHeteroThis), false);
    assert.equal(isSubtypeOf(t, fnOnlyDogThis, fnDogAndBare), false);
    assert.equal(isSubtypeOf(t, fnHeteroThis, objDogAndBare), true);
    assert.equal(isSubtypeOf(t, objDogAndBare, fnDogAndBare), true);
  });

  it("never conflates TY_TPARAMs from distinct overloads or mismatched constraints in sameTypeParam", () => {
    const t = new TypeTable();
    const tStr = t.internString();
    const tNum = t.internNumber();
    const tpOv0 = t.internTParam("demo:main.ts#f$ov0", 0, "T", tStr);
    const tpOv1 = t.internTParam("demo:main.ts#f$ov1", 0, "U", tNum);
    assert.equal(isSubtypeOf(t, tpOv0, tpOv1), false);
    assert.equal(isSubtypeOf(t, tpOv1, tpOv0), false);
    assert.equal(isSubtypeOf(t, tpOv0, tpOv0), true);

    // Even in a synthetic or hot-reload merged table where two entries share (owner, index) with different bounds:
    const tpMergedStr = t.internTParam("demo:main.ts#f", 0, "T", tStr);
    const tpMergedNum = t.internTParam("demo:main.ts#f", 0, "T", tNum);
    const tpMergedUnbounded = t.internTParam("demo:main.ts#f", 0, "T");
    assert.equal(isSubtypeOf(t, tpMergedStr, tpMergedNum), false);
    assert.equal(isSubtypeOf(t, tpMergedStr, tpMergedUnbounded), true);
  });
});
