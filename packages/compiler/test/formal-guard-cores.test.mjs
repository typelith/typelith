// The generated recursive cores of mir/analysis/type-guards.gen.ts (Lean `ts_def`, EngineTypes/GuardsAndSubtype.lean), reached
// through what the compiler calls (mir/ir/type-class.ts, emit/functions/m5-type-check.ts atomsOf), against a small model of which values a type
// holds. The model is written here and shares no code with them: it is the least fixpoint of the table over a few witness values, and
// leaves a value out where the type does not decide it. So every value it does put in a type must pass that type's runtime check and fit
// its class, its representation, its tag check and its nullish answer. The generated cores may accept more, never less.
// Inputs: random tables over every TypeEntry tag (with cycles), and (with the checker) the program type pools of real programs with std.
// The constructs the check reports as an ICE are pinned below.

import assert from "node:assert/strict";
import { describe, it, test } from "node:test";

import * as T from "../src/hir/types/types.ts";
import { REP_BOOL, REP_F32, REP_F64, REP_I32, REP_REF, REP_U32, REP_VALUE, REP_VOID } from "../src/mir/ir/ops.ts";
import {
  CLS_BIGINT, CLS_BOOLEAN, CLS_NULLISH, CLS_NUMBER, CLS_OBJECT, CLS_OTHER, CLS_STRING, CLS_VOID, REFK_ARRAY, REFK_FUNCTION, REFK_HEAP,
  REFK_STRING, RT_BINDINGS_MODULE, admitsNullish, classOf, isArrayLike, refKindOf, repOfType,
} from "../src/mir/ir/type-class.ts";
import { TYPE_BIGINT } from "../src/emit/ir/m5-abi.gen.ts";
import { atomsOf } from "../src/emit/functions/m5-type-check.ts";
import { MirIce } from "../src/mir/verification/ice.ts";
import { compileSource } from "./support/front-end.mjs";

// ---- the model: which witness values a type holds ----------------------------------------------------------------

const RECORD = {}, CALLABLE = () => {}, INSTANCE = { C: Object.create({ of: "m#C" }), D: Object.create({ of: "m#D" }) };
const WITNESSES = [null, undefined, true, 1, 2, "a", "b", 7n, RECORD, CALLABLE, INSTANCE.C, INSTANCE.D, [], [1], ["a"], [1, "a"], [undefined]];
const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isReference = (v) => ["array", "object", "function"].includes(kindOf(v));
const admitted = (mask, v) => ({ string: T.ADMITS_STRING, number: T.ADMITS_NUMBER, boolean: T.ADMITS_BOOLEAN, bigint: T.ADMITS_BIGINT }[kindOf(v)] & mask) !== 0;
const literalValue = (lit) => (lit.kind === T.LIT_BIGINT ? BigInt(lit.value) : lit.value);

/** Whether the entry `e` holds `v`, given `holds(id, v)` for the ids in it. */
function entryHolds(types, e, v, holds) {
  switch (e.tag) {
    case T.TY_UNKNOWN: return true;
    case T.TY_VOID: case T.TY_UNDEFINED: return v === undefined;
    case T.TY_NULL: return v === null;
    case T.TY_NUMBER: case T.TY_BOOLEAN: case T.TY_STRING: case T.TY_BIGINT:
      return kindOf(v) === { [T.TY_NUMBER]: "number", [T.TY_BOOLEAN]: "boolean", [T.TY_STRING]: "string", [T.TY_BIGINT]: "bigint" }[e.tag];
    case T.TY_LIT: return literalValue(e.lit) === v;
    case T.TY_ENUM: return e.members.some((m) => (e.memberName === "" || e.memberName === m.name) && (m.kind === T.LIT_NUMBER ? m.numValue : m.strValue) === v);
    case T.TY_OBJECT_KW: return isReference(v);
    case T.TY_CLASS: return v === INSTANCE.C ? e.def === "m#C" : v === INSTANCE.D && e.def === "m#D";
    case T.TY_FUNC: return v === CALLABLE;
    case T.TY_ARRAY: return Array.isArray(v) && v.every((x) => holds(e.elem, x));
    case T.TY_TUPLE: {
      if (!Array.isArray(v)) return false;
      const rest = e.elements.find((x) => x.kind === T.TUP_REST), fixed = e.elements.filter((x) => x.kind !== T.TUP_REST);
      return v.length >= fixed.filter((x) => x.kind === T.TUP_REQ).length && (rest !== undefined || v.length <= fixed.length)
        && v.every((x, i) => (i < fixed.length ? holds(fixed[i].type, x) || (fixed[i].kind === T.TUP_OPT && x === undefined) : holds(rest.type, x)));
    }
    case T.TY_OBJECT: {
      if (e.callSignatures.length > 0 || e.constructSignatures.length > 0) return v === CALLABLE && e.members.length === 0;
      const open = e.members.length === 0 && e.stringIndex === undefined && e.numberIndex === undefined;
      if (open || (e.flags & T.OBJ_FLAG_NONNULLISH_TOP) !== 0) return v !== null && v !== undefined;
      return admitted(e.flags >> T.OBJ_ADMITS_SHIFT, v) || v === RECORD; // a record with these members
    }
    case T.TY_IFACE: {
      if (e.def.startsWith(`${RT_BINDINGS_MODULE}#`)) return false; // runtime objects: no witness here
      const body = types.ifaceBody?.(e.def);
      if (admitted(e.admits ?? 0, v)) return true;
      return body === undefined ? types.ifaceInProgram?.(e.def) !== true && v === RECORD : holds(body, v);
    }
    case T.TY_TPARAM: return holds(e.constraint, v);
    case T.TY_DELAYED: return e.resolved !== 0 && holds(e.resolved, v);
    case T.TY_UNION: return e.members.some((m) => holds(m, v));
    case T.TY_INTERSECTION: return e.members.length > 0 && e.members.every((m) => holds(m, v));
    case T.TY_MACHINE: return (e.machine === T.MACH_I32 || e.machine === T.MACH_U32 || e.machine === T.MACH_F32) && kindOf(v) === "number";
    default: return false; // never, templates, symbols, this types, boxes: no witness here
  }
}

/** The least fixpoint over ids 1..size: `values(id)` is the witnesses the type holds. Id 0 (no type) holds all of them. */
function model(types, size) {
  const sets = Array.from({ length: size + 1 }, () => new Set());
  const holds = (id, v) => id === 0 || (sets[id]?.has(v) ?? false);
  for (let changed = true; changed;) {
    changed = false;
    for (let id = 1; id <= size; id++) {
      const e = types.getType(id);
      if (e === undefined) continue;
      for (const v of WITNESSES) if (!sets[id].has(v) && entryHolds(types, e, v, holds)) { sets[id].add(v); changed = true; }
    }
  }
  return (id) => (id === 0 ? new Set(WITNESSES) : sets[id]);
}

// ---- what the generated cores say about one value ----------------------------------------------------------------

/** Whether the runtime check `atoms` lets `v` through. */
function passes(atoms, v) {
  const kind = kindOf(v), heap = isReference(v) || kind === "string" || kind === "bigint";
  return atoms.any || (atoms.nul && v === null) || (atoms.undef && v === undefined) || (atoms.num && kind === "number")
    || (atoms.bool && kind === "boolean") || (atoms.str && kind === "string") || (atoms.arr && kind === "array") || (atoms.fn && kind === "function")
    || (atoms.heap && heap) || ((atoms.obj || atoms.nonPrimitive) && isReference(v)) || (atoms.typeIds.includes(TYPE_BIGINT) && kind === "bigint")
    || atoms.literals.some((lit) => literalValue(lit) === v) || atoms.classes.some((def) => v === INSTANCE[def.slice(2)])
    || (kind === "array" && atoms.tuples.some((t) => v.length >= t.required && (t.rest !== undefined || v.length <= t.fixed.length)
      && v.every((x, i) => passes(t.fixed[i] ?? t.rest, x))))
    || atoms.intersections.some((group) => group.every((a) => passes(a, v)));
}

const CLASS_HOLDS = {
  [CLS_OTHER]: () => true, [CLS_NUMBER]: (v) => kindOf(v) === "number", [CLS_BOOLEAN]: (v) => kindOf(v) === "boolean",
  [CLS_STRING]: (v) => kindOf(v) === "string", [CLS_BIGINT]: (v) => kindOf(v) === "bigint", [CLS_VOID]: (v) => v === undefined,
  [CLS_NULLISH]: (v) => v === null || v === undefined, [CLS_OBJECT]: (v) => isReference(v) || kindOf(v) === "string",
};
const REP_HOLDS = {
  [REP_VALUE]: () => true, [REP_VOID]: (v) => v === undefined, [REP_BOOL]: (v) => kindOf(v) === "boolean",
  [REP_F64]: (v) => kindOf(v) === "number", [REP_I32]: (v) => kindOf(v) === "number", [REP_U32]: (v) => kindOf(v) === "number", [REP_F32]: (v) => kindOf(v) === "number",
  [REP_REF]: (v) => isReference(v) || kindOf(v) === "string",
};
const REF_KIND_HOLDS = {
  [REFK_HEAP]: () => true, [REFK_STRING]: (v) => kindOf(v) === "string", [REFK_ARRAY]: (v) => kindOf(v) === "array", [REFK_FUNCTION]: (v) => kindOf(v) === "function",
};

/** Checks every core on one id against the values the model puts in it; counts the ICE reasons of its check. */
function checkId(types, id, values, seen) {
  const cls = classOf(types, id), rep = repOfType(types, id), refKind = refKindOf(types, id);
  const nullish = admitsNullish(types, id), arrayLike = isArrayLike(types, id);
  let atoms;
  try { atoms = atomsOf(types, id); } catch (e) {
    if (!(e instanceof MirIce)) throw e;
    for (const reason of e.message.slice(e.message.indexOf("): ") + 3).split("; ")) seen.ices.set(reason, (seen.ices.get(reason) ?? 0) + 1);
  }
  for (const v of values) {
    const at = () => `type #${id} ${JSON.stringify(types.getType(id))} holds ${kindOf(v)} ${String(v?.of ?? (typeof v === "object" ? JSON.stringify(v) : String(v)))}`;
    seen.values++;
    if (atoms !== undefined) assert.ok(passes(atoms, v), `${at()}: the runtime check rejects it`);
    assert.ok(CLASS_HOLDS[cls](v), `${at()}: class ${cls}`);
    assert.ok(REP_HOLDS[rep]?.(v), `${at()}: representation ${rep}`);
    if (rep === REP_REF) assert.ok(REF_KIND_HOLDS[refKind](v), `${at()}: tag check ${refKind}`);
    if (v === null || v === undefined) assert.ok(nullish, `${at()}: admitsNullish is false`);
    if (arrayLike) assert.ok(Array.isArray(v), `${at()}: isArrayLike`);
  }
}

// ---- random tables over every tag -------------------------------------------------------------------------------

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const IFACES = ["m#I", "m#J", "lib.d.ts#K", `${RT_BINDINGS_MODULE}#Bytes`, `${RT_BINDINGS_MODULE}#TableCursor`, `${RT_BINDINGS_MODULE}#Table`, `${RT_BINDINGS_MODULE}#Token`];
const TAGS = [
  T.TY_VOID, T.TY_UNDEFINED, T.TY_NULL, T.TY_BOOLEAN, T.TY_NUMBER, T.TY_BIGINT, T.TY_STRING, T.TY_NEVER, T.TY_UNKNOWN,
  T.TY_OBJECT_KW, T.TY_WELLKNOWN_SYM, T.TY_LIT, T.TY_TEMPLATE, T.TY_POLY_THIS, T.TY_CLASS, T.TY_OBJECT, T.TY_IFACE,
  T.TY_ARRAY, T.TY_TUPLE, T.TY_FUNC, T.TY_UNION, T.TY_INTERSECTION, T.TY_TPARAM, T.TY_DELAYED, T.TY_ENUM, T.TY_MACHINE,
  T.TY_BOX,
];

function randomTable(seed, size) {
  const r = rng(seed);
  const int = (n) => Math.floor(r() * n);
  const pick = (xs) => xs[int(xs.length)];
  const id = () => 1 + int(size);
  const idOrNone = () => (r() < 0.2 ? 0 : id());
  const ids = () => Array.from({ length: int(4) }, id);
  const sig = () => ({ typeParams: [], params: [{ type: id(), optional: false, rest: false }], returnType: id(), thisType: idOrNone() });
  const entries = new Map();
  for (let i = 1; i <= size; i++) {
    const tag = pick(TAGS);
    let e;
    switch (tag) {
      case T.TY_WELLKNOWN_SYM: e = { tag, sym: 1 }; break;
      case T.TY_LIT: e = { tag, lit: pick([
        { kind: T.LIT_STRING, value: "a" }, { kind: T.LIT_STRING, value: "b" }, { kind: T.LIT_NUMBER, value: 1 },
        { kind: T.LIT_BOOLEAN, value: true }, { kind: T.LIT_BIGINT, value: "7" }]) }; break;
      case T.TY_TEMPLATE: e = { tag, head: "x", spans: [{ type: id(), literal: "" }] }; break;
      case T.TY_POLY_THIS: e = { tag, owner: "m#C" }; break;
      case T.TY_CLASS: e = { tag, def: pick(["m#C", "m#D", "std:machine-types.d.ts#BufU8"]), typeArgs: [] }; break;
      case T.TY_OBJECT: {
        const members = ["a", "b"].filter(() => r() < 0.6).map((name) => ({ name, type: id(), flags: r() < 0.3 ? T.MEM_OPTIONAL : 0, sym: 0 }));
        const flags = pick([0, T.OBJ_FLAG_NONNULLISH_TOP, int(16) << T.OBJ_ADMITS_SHIFT, T.OBJ_FLAG_CLASS_CTOR]);
        e = { tag, members, callSignatures: r() < 0.2 ? [sig()] : [], constructSignatures: r() < 0.15 ? [sig()] : [],
          stringIndex: r() < 0.15 ? { valueType: id(), readonly: false } : undefined,
          numberIndex: r() < 0.1 ? { valueType: id(), readonly: false } : undefined, flags };
        break;
      }
      case T.TY_IFACE: e = { tag, def: pick(IFACES), typeArgs: [], admits: pick([0, 0, int(16)]) }; break;
      case T.TY_ARRAY: e = { tag, elem: id(), readonly: false }; break;
      case T.TY_TUPLE: {
        const elements = [];
        for (let k = int(3); k > 0; k--) elements.push({ kind: T.TUP_REQ, type: id() });
        for (let k = int(2); k > 0; k--) elements.push({ kind: T.TUP_OPT, type: id() });
        if (r() < 0.4) elements.push({ kind: T.TUP_REST, type: id() });
        e = { tag, elements, readonly: false };
        break;
      }
      case T.TY_FUNC: e = { tag, signatures: [sig()] }; break;
      case T.TY_UNION: case T.TY_INTERSECTION: e = { tag, members: ids() }; break;
      case T.TY_TPARAM: e = { tag, owner: "m#f", index: 0, constraint: idOrNone(), defaultType: 0 }; break;
      case T.TY_DELAYED: e = { tag, resolved: r() < 0.5 ? id() : 0, spec: r() < 0.7
        ? { op: T.DELAYED_INDEX_ACCESS, objectType: id(), indexType: id() } : { op: T.DELAYED_AWAITED, target: id() } }; break;
      case T.TY_ENUM: e = { tag, def: "m#E", memberName: pick(["", "A", "B"]), members: pick([
        [{ name: "A", kind: T.LIT_NUMBER, numValue: 1 }, { name: "B", kind: T.LIT_NUMBER, numValue: 2 }],
        [{ name: "A", kind: T.LIT_STRING, strValue: "a" }, { name: "B", kind: T.LIT_STRING, strValue: "b" }],
        [{ name: "A", kind: T.LIT_NUMBER, numValue: 1 }, { name: "B", kind: T.LIT_STRING, strValue: "b" }], []]) }; break;
      // kinds 1..3 and 5, plus 4: out of range retired externref, so the generated walk must report it
      case T.TY_MACHINE: e = { tag, machine: 1 + int(5) }; break;
      case T.TY_BOX: e = { tag, inner: id() }; break;
      default: e = { tag };
    }
    entries.set(i, e);
  }
  // Premises of the Lean theorems (`Agrees`): the body of an interface is an object row, and the interface admits the
  // primitives its body admits. Without an object row in the table, m#I has no body.
  const rows = [...entries.keys()].filter((i) => entries.get(i).tag === T.TY_OBJECT);
  const bodies = new Map(rows.length > 0 ? [["m#I", pick(rows)]] : []);
  for (const e of entries.values()) if (bodies.has(e.def) && e.tag === T.TY_IFACE) e.admits |= entries.get(bodies.get(e.def)).flags >> T.OBJ_ADMITS_SHIFT;
  return {
    getType: (t) => entries.get(t),
    ifaceBody: (def) => bodies.get(def),
    ifaceInProgram: (def) => def.startsWith("m#"),
  };
}

test("every value a random type holds passes its check and fits its class, representation and tag (cycles included)", () => {
  const seen = { ices: new Map(), values: 0 };
  const tags = new Set();
  for (let seed = 1; seed <= 4000; seed++) {
    const types = randomTable(seed, 12);
    const values = model(types, 13);
    for (let id = 0; id <= 13; id++) {
      const e = types.getType(id);
      if (e !== undefined) tags.add(e.tag);
      checkId(types, id, values(id), seen);
    }
  }
  assert.deepEqual([...tags].sort((a, b) => a - b), [...TAGS].sort((a, b) => a - b), "every TypeEntry tag was generated");
  assert.ok(seen.values > 100_000, `the model placed only ${seen.values} values`);
  // Exactly these constructs have no runtime check.
  assert.deepEqual([...seen.ices.keys()].sort(), [
    "indexed access into an open row", "interface declared in the program has no structural body", "machine type without a runtime check",
    "polymorphic this type without a runtime check", "type id without a table entry", "well-known symbol type without a runtime check",
  ]);
});

test("the MIR-internal types: class, representation, nullish answer and check of each", async () => {
  const { MTY_BOOLEAN, MTY_I32, MTY_INT, MTY_NULL, MTY_NUMBER, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN, MTY_VOID, REP_I64 } = await import("../src/mir/ir/ops.ts");
  const types = { getType: () => undefined };
  const flagsOf = (id) => Object.entries(atomsOf(types, id)).filter(([, v]) => v === true).map(([k]) => k);
  for (const [id, cls, rep, nullish, flags] of [
    [MTY_UNKNOWN, CLS_OTHER, REP_VALUE, true, ["any"]], [MTY_NUMBER, CLS_NUMBER, REP_F64, false, ["num"]], [MTY_BOOLEAN, CLS_BOOLEAN, REP_BOOL, false, ["bool"]],
    [MTY_STRING, CLS_STRING, REP_REF, false, ["str"]], [MTY_VOID, CLS_VOID, REP_VOID, true, ["undef"]], [MTY_NULL, CLS_NULLISH, REP_VALUE, true, ["nul"]],
    [MTY_UNDEFINED, CLS_NULLISH, REP_VALUE, true, ["undef"]], [MTY_I32, CLS_OTHER, REP_I32, false, ["num"]], [MTY_INT, CLS_NUMBER, REP_I64, false, ["num"]],
  ]) {
    assert.deepEqual([classOf(types, id), repOfType(types, id), admitsNullish(types, id), flagsOf(id)], [cls, rep, nullish, flags], `MIR type ${id}`);
  }
  assert.throws(() => atomsOf(types, -1000), /unknown MIR type/);
});

// ---- real program type pools (needs the checker) ----------------------------------------------------------------------

const PROGRAMS = [
  `interface Shape { kind: string; area(): number }
class Circle implements Shape { kind = "c"; r: number; constructor(r: number) { this.r = r; } area(): number { return 3 * this.r * this.r; } }
type Pair = [number, string?];
type Run = [number, ...boolean[]];
interface Row { a: number; b?: string }
function first(r: Row): Row["a"] { return r.a; }
enum E { A = 1, B = 2 }
const pairs: Pair[] = [[1, "x"], [2]];
const runs: Run[] = [[1, true, false], [2]];
const m = new Map<string, number>([["a", 1]]);
export const out = [new Circle(2).area(), first({ a: 1 }), E.A, pairs.length, runs.length, m.get("a")];
`,
  `type Tree = { value: number; children: Tree[] } | null;
function sum(t: Tree): number { if (t === null) return 0; let s = t.value; for (const c of t.children) s += sum(c); return s; }
const fns: Array<(x: number) => string> = [(x) => String(x)];
const u: string | number | undefined = Math.random() > 2 ? "a" : 1;
export const out = [sum({ value: 1, children: [null] }), fns[0]!(3), typeof u, [..."ab"].join("-"), JSON.stringify({ a: [1, 2] })];
`,
];

describe("the same on every type of real programs with std", () => {
  for (const [k, src] of PROGRAMS.entries()) {
    it(`program ${k + 1}`, async () => {
      const { programViewOf } = await import("../src/mir/ir/program-view.ts");
      const out = await compileSource(src, { stdClosure: true });
      const types = programViewOf(out.program, out.std.index.lang).types;
      const size = out.program.types.size;
      assert.ok(size > 200, `program pool has ${size} types`);
      const values = model(types, size), seen = { ices: new Map(), values: 0 };
      for (let id = 0; id <= size; id++) checkId(types, id, values(id), seen);
      assert.ok(seen.values > size, `the model placed only ${seen.values} values in ${size} types`);
    });
  }
});

describe("contravariant and callable generic interfaces under BodyShapeHolds", () => {
  it("guards generic interfaces with contravariant parameters cleanly via their erased structural skeleton", () => {
    // 1: string, 2: number, 3: T, 4: { run(x: T): number }, 5: Sink<string>, 6: (x: T) => number, 7: Mapper<string>
    const entries = new Map([
      [1, { tag: T.TY_STRING }],
      [2, { tag: T.TY_NUMBER }],
      [3, { tag: T.TY_TPARAM, owner: "demo:m.ts#Sink", index: 0, name: "T", constraint: 0, defaultType: 0 }],
      [4, {
        tag: T.TY_OBJECT,
        members: [{ name: "run", type: 6, flags: T.MEM_METHOD, sym: 0 }],
        callSignatures: [],
        constructSignatures: [],
        stringIndex: undefined,
        numberIndex: undefined,
        flags: 0,
      }],
      [5, { tag: T.TY_IFACE, def: "demo:m.ts#Sink", typeArgs: [1], admits: 0 }],
      [6, { tag: T.TY_FUNC, signatures: [{ typeParams: [], params: [{ type: 3, optional: false, rest: false }], returnType: 2, thisType: 0 }] }],
      [7, { tag: T.TY_IFACE, def: "demo:m.ts#Mapper", typeArgs: [1], admits: 0 }],
    ]);
    const types = {
      getType: (id) => entries.get(id),
      ifaceBody: (d) => (d === "demo:m.ts#Sink" ? 4 : d === "demo:m.ts#Mapper" ? 6 : undefined),
      ifaceInProgram: (d) => d === "demo:m.ts#Sink" || d === "demo:m.ts#Mapper",
    };
    assert.equal(classOf(types, 5), CLS_OBJECT);
    assert.equal(repOfType(types, 5), REP_REF);
    assert.equal(admitsNullish(types, 5), false);
    const sinkAtoms = atomsOf(types, 5);
    assert.equal(sinkAtoms.obj, true);
    assert.equal(sinkAtoms.fn, false);

    assert.equal(classOf(types, 7), CLS_OBJECT);
    assert.equal(repOfType(types, 7), REP_REF);
    assert.equal(admitsNullish(types, 7), false);
    const mapperAtoms = atomsOf(types, 7);
    assert.equal(mapperAtoms.fn, true);
  });
});
