import assert from "node:assert/strict";
import { test } from "node:test";
import { TypeTable, LIT_BIGINT } from "../src/hir/types/types.ts";
import { isSubtypeOf } from "../src/hir/types/subtype-driver.ts";
import { repOfType } from "../src/mir/ir/type-class.ts";
import { REP_BOOL, REP_F64, REP_REF, REP_VALUE } from "../src/mir/ir/ops.ts";
import { atomsOf } from "../src/emit/functions/m5-type-check.ts";
import { TYPE_BIGINT } from "../src/emit/ir/m5-abi.gen.ts";

function matches(atoms, v) {
  return atoms.any || (atoms.nul && v === null) || (atoms.undef && v === undefined)
    || (atoms.num && typeof v === "number") || (atoms.bool && typeof v === "boolean")
    || (atoms.str && typeof v === "string") || (atoms.typeIds.includes(TYPE_BIGINT) && typeof v === "bigint")
    || atoms.literals.some(lit => (lit.kind === LIT_BIGINT ? BigInt(lit.value) : lit.value) === v)
    || (Array.isArray(v) && atoms.tuples.some(t => v.length >= t.required &&
      (t.rest || v.length <= t.fixed.length) && v.every((x, i) => matches(t.fixed[i] ?? t.rest, x))))
    || atoms.intersections.some(group => group.every(a => matches(a, v)));
}

test("finite primitive TYPS universe commutes with atoms, representations and subtype widening", () => {
  const table = new TypeTable();
  const universe = [null, undefined, false, true, -0, 1, 2, NaN, "", "a", "b", 0n, 7n];
  const cases = new Map();
  const add = (id, pred) => cases.set(id, universe.filter(pred));
  add(table.internNever(), () => false);
  add(table.internUnknown(), () => true);
  add(table.internNull(), v => v === null);
  add(table.internUndefined(), v => v === undefined);
  for (const [kind, id] of [["number", table.internNumber()], ["boolean", table.internBoolean()],
                           ["string", table.internString()], ["bigint", table.internBigInt()]]) {
    add(id, v => typeof v === kind);
  }
  for (const [v, id] of [[0, table.internLitNumber(0)], [1, table.internLitNumber(1)],
    [false, table.internLitBoolean(false)], [true, table.internLitBoolean(true)],
    ["a", table.internLitString("a")], [7n, table.internLitBigInt(7n)]]) add(id, x => x === v);
  const leaves = [...cases];
  for (const [left, a] of leaves) for (const [right, b] of leaves) {
    add(table.internUnion([left, right]), x => a.includes(x) || b.includes(x));
    add(table.internIntersection([left, right]), x => a.includes(x) && b.includes(x));
  }
  const wire = TypeTable.fromWords(table.toWords());
  for (const [id, values] of cases) {
    const atoms = atomsOf(wire, id);
    assert.deepEqual(universe.filter(v => matches(atoms, v)), values, `atoms of #${id}`);
    const rep = repOfType(wire, id);
    for (const v of values) {
      assert.ok(rep === REP_VALUE || (rep === REP_F64 && typeof v === "number") ||
        (rep === REP_BOOL && typeof v === "boolean") || (rep === REP_REF && typeof v === "string"), `rep of #${id}`);
    }
    for (const [target, accepted] of cases) {
      if (isSubtypeOf(wire, id, target)) assert.ok(values.every(v => accepted.includes(v)), `#${id} <: #${target}`);
    }
  }
});

test("substituting a closed row key selects its field, including optional undefined", async () => {
  const { DELAYED_INDEX_ACCESS, MEM_OPTIONAL, TY_DELAYED } = await import("../src/hir/types/types.ts");
  const t = new TypeTable();
  const num = t.internNumber(), str = t.internString(), missing = t.internUndefined();
  const row = t.internObject({members: [{name: "x", type: num}, {name: "y", type: str, flags: MEM_OPTIONAL}]});
  const x = t.internLitString("x"), y = t.internLitString("y");
  const index = indexType => t.getType(t.internDelayed({op: DELAYED_INDEX_ACCESS, objectType: row, indexType}));
  const param = t.internTParam("m#f", 0, "K", t.internUnion([x, y]));
  const open = t.internDelayed({op: DELAYED_INDEX_ACCESS, objectType: row, indexType: param});
  assert.deepEqual([undefined, "field", 3, false].filter(v => matches(atomsOf(t, open), v)), [undefined, "field", 3]);
  assert.deepEqual(["x", "y", "z"].filter(v => matches(atomsOf(t, param), v)), ["x", "y"]);
  assert.equal(index(x).tag, TY_DELAYED);
  assert.equal(index(x).resolved, num);
  assert.equal(index(y).resolved, t.internUnion([str, missing]));
  assert.equal(index(t.internUnion([x, y])).resolved, t.internUnion([num, str, missing]));
  assert.equal(index(t.internLitString("absent")).resolved, 0);
});

test("deep finite guards preserve literals; a numeric enum takes any number and a member of it its own value", async () => {
  const { TY_DELAYED, TY_LIT, LIT_NUMBER } = await import("../src/hir/types/types.ts");
  const pool = { getType: id => id === 20
    ? {tag: TY_LIT, lit: {kind: LIT_NUMBER, value: 17}}
    : {tag: TY_DELAYED, resolved: id + 1} };
  assert.equal(repOfType(pool, 1), REP_F64);
  assert.deepEqual([16, 17].filter(v => matches(atomsOf(pool, 1), v)), [17]);
  const t = new TypeTable();
  const members = [{name: "A", kind: LIT_NUMBER, numValue: 1}, {name: "B", kind: LIT_NUMBER, numValue: 2}];
  const all = t.internEnum("m#E", members);
  const a = t.internEnum("m#E", members, "A");
  assert.deepEqual([0, 1, 2, 3, "a"].filter(v => matches(atomsOf(t, all), v)), [0, 1, 2, 3]);
  assert.deepEqual([0, 1, 2].filter(v => matches(atomsOf(t, a), v)), [1]);
  const { LIT_STRING } = await import("../src/hir/types/types.ts");
  const mixed = [members[0], {name: "Text", kind: LIT_STRING, strValue: "a"}];
  assert.deepEqual([0, 1, 2].filter(v => matches(atomsOf(t, t.internEnum("m#Mixed", mixed)), v)), [1]);
  assert.equal(repOfType(t, t.internEnum("m#Mixed", mixed)), REP_VALUE);
  assert.equal(repOfType(t, t.internEnum("m#Mixed", mixed, "A")), REP_F64);
  assert.equal(repOfType(t, t.internEnum("m#Mixed", mixed, "Text")), REP_REF);
});

test("an unconstrained type parameter may denote null", async () => {
  const { OBJ_FLAG_NONNULLISH_TOP } = await import("../src/hir/types/types.ts");
  const t = new TypeTable();
  const top = t.internObject({ members: [], flags: OBJ_FLAG_NONNULLISH_TOP });
  const param = t.internTParam("m#f", 0, "T", 0, 0);
  assert.equal(isSubtypeOf(t, param, top), false);
});

test("proved class joins and meets preserve every admitted primitive tag", async () => {
  const { TY_UNKNOWN, TY_NUMBER, TY_BOOLEAN, TY_STRING, TY_BIGINT, TY_VOID, TY_NULL, TY_OBJECT_KW,
    TY_UNION, TY_INTERSECTION } = await import("../src/hir/types/types.ts");
  const { CLS_STRING, CLS_OBJECT, CLS_OTHER, classOf } = await import("../src/mir/ir/type-class.ts");
  const tags = ["number", "boolean", "string", "bigint", "null", "undefined", "object"];
  const classes = [tags, ["number"], ["boolean"], ["string"], ["bigint"], ["undefined"],
    ["null", "undefined"], ["string", "object"]];
  const leaves = [TY_UNKNOWN, TY_NUMBER, TY_BOOLEAN, TY_STRING, TY_BIGINT, TY_VOID, TY_NULL, TY_OBJECT_KW];
  // Raw entries preserve operand order and duplicates through the recursive classifier.
  const entries = [undefined, ...leaves.map(tag => ({tag}))];
  const pool = {getType: id => entries[id]};
  function classifyPair(tag, a, b) {
    const id = entries.push({tag, members: [a + 1, b + 1]}) - 1;
    return classOf(pool, id);
  }
  for (let a = 0; a < classes.length; a++) {
    assert.equal(classOf(pool, a + 1), a);
    for (let b = 0; b < classes.length; b++) {
      const join = classifyPair(TY_UNION, a, b);
      const meet = classifyPair(TY_INTERSECTION, a, b);
      for (const tag of tags) {
        if (classes[a].includes(tag) || classes[b].includes(tag)) assert.ok(classes[join].includes(tag), `join(${a}, ${b}) lost ${tag}`);
        if (classes[a].includes(tag) && classes[b].includes(tag)) assert.ok(classes[meet].includes(tag), `meet(${a}, ${b}) lost ${tag}`);
      }
    }
  }
  assert.equal(classifyPair(TY_UNION, CLS_STRING, CLS_OBJECT), CLS_OTHER);
  assert.equal(classifyPair(TY_INTERSECTION, CLS_STRING, CLS_OBJECT), CLS_STRING);
  assert.equal(classifyPair(TY_INTERSECTION, CLS_OBJECT, CLS_STRING), CLS_STRING);
  const { ADMITS_STRING, OBJ_ADMITS_SHIFT, MEM_READONLY } = await import("../src/hir/types/types.ts");
  const t = new TypeTable();
  const row = t.internObject({ members: [{name: "length", type: t.internNumber(), flags: MEM_READONLY}],
    flags: ADMITS_STRING << OBJ_ADMITS_SHIFT });
  const intersection = t.internIntersection([t.internString(), row]);
  assert.equal(classOf(t, intersection), CLS_STRING);
  assert.equal(repOfType(t, intersection), REP_REF);
  assert.ok(matches(atomsOf(t, intersection), "hello"));
});

test("function guards observe callability while HIR distinguishes return types", () => {
  const t = new TypeTable();
  const fun = returnType => t.internFunc([{params: [], returnType}]);
  const num = fun(t.internNumber()), str = fun(t.internString());
  assert.equal(isSubtypeOf(t, num, str), false);
  assert.equal(isSubtypeOf(t, str, num), false);
  assert.equal(atomsOf(t, num).fn, true);
  assert.deepEqual(atomsOf(t, num), atomsOf(t, str));
});

test("row guard and representation agree on all primitive-admission masks", async () => {
  const { OBJ_ADMITS_SHIFT, ADMITS_BOOLEAN, ADMITS_NUMBER, ADMITS_BIGINT, ADMITS_STRING } = await import("../src/hir/types/types.ts");
  const t = new TypeTable();
  for (let mask = 0; mask < 16; mask++) {
    const id = t.internObject({ members: [{name: "x", type: t.internString()}], flags: mask << OBJ_ADMITS_SHIFT });
    const atoms = atomsOf(t, id);
    assert.equal(atoms.bool, Boolean(mask & ADMITS_BOOLEAN));
    assert.equal(atoms.num, Boolean(mask & ADMITS_NUMBER));
    assert.equal(atoms.str, Boolean(mask & ADMITS_STRING));
    assert.equal(atoms.typeIds.includes(TYPE_BIGINT), Boolean(mask & ADMITS_BIGINT));
    assert.equal(repOfType(t, id), mask & (ADMITS_BOOLEAN | ADMITS_NUMBER | ADMITS_BIGINT) ? REP_VALUE : REP_REF);
  }
});

test("tuple plans commute with projected membership and HIR widening on a finite universe", async () => {
  const { TUP_REQ, TUP_OPT, TUP_REST } = await import("../src/hir/types/types.ts");
  const table = new TypeTable();
  const leaves = [[table.internString(), v => typeof v === "string"],
    [table.internLitNumber(1), v => v === 1]];
  const cases = [];
  const values = [undefined, null, "s", 1, 2];
  const universe = [[]];
  for (const x of values) for (const y of values) {
    universe.push([x], [x, y]);
    for (const z of values) universe.push([x, y, z]);
  }
  for (const [a, acceptsA] of leaves) for (const [b, acceptsB] of leaves) {
    for (const kind of [TUP_REQ, TUP_OPT, TUP_REST]) {
      const id = table.internTuple([{kind: TUP_REQ, type: a}, {kind, type: b}], true);
      const expected = universe.map(xs => xs.length >= (kind === TUP_REQ ? 2 : 1) &&
        (kind === TUP_REST || xs.length <= 2) && acceptsA(xs[0]) &&
        xs.slice(1).every(x => acceptsB(x) || (kind === TUP_OPT && x === undefined)));
      cases.push({id, expected});
    }
  }
  const wire = TypeTable.fromWords(table.toWords());
  for (const {id, expected} of cases) {
    const atoms = atomsOf(wire, id);
    assert.equal(repOfType(wire, id), REP_REF);
    assert.deepEqual(universe.map(xs => matches(atoms, xs)), expected);
    for (const target of cases) if (isSubtypeOf(wire, id, target.id)) {
      assert.ok(expected.every((accept, i) => !accept || target.expected[i]), `#${id} <: #${target.id}`);
    }
  }
});

test("direct cell checks require the GC layout chosen by M4, including in tuple slots", async () => {
  const { MACH_I32, MACH_I64, MACH_F32, TUP_REQ } = await import("../src/hir/types/types.ts");
  const { TYPE_CAPTURED_SCALAR, TYPE_CAPTURED_VALUE, TYPE_BOXED_I64 } = await import("../src/emit/ir/m5-abi.gen.ts");
  const { boxRep } = await import("../src/mir/legalization/m4-legalize-rep.ts");
  const { emptyAtoms } = await import("../src/emit/functions/m5-type-check.ts");
  const types = new TypeTable();
  const machine = types.internMachine(MACH_I64);
  const exact = id => ({ ...emptyAtoms(), typeIds: [id] });
  assert.deepEqual(atomsOf(types, machine), exact(TYPE_BOXED_I64));
  for (const [inner, traced] of [[types.internUnknown(), true], [types.internString(), true],
    [types.internNumber(), false], [types.internBoolean(), false], [machine, false],
    [types.internMachine(MACH_I32), false], [types.internMachine(MACH_F32), false]]) {
    const cell = types.internBox(inner);
    const expected = exact(traced ? TYPE_CAPTURED_VALUE : TYPE_CAPTURED_SCALAR);
    assert.equal(boxRep({types}, cell) === REP_VALUE, traced);
    assert.deepEqual(atomsOf(types, cell), expected);
    const tuple = types.internTuple([{kind: TUP_REQ, type: cell}], true);
    assert.deepEqual(atomsOf(types, tuple).tuples[0].fixed[0], expected);
  }
});
