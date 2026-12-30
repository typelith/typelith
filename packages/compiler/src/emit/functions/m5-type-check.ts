import { layoutEntry, metadataWord } from "../hot-reload/m5-hot-entries.ts";
// @typelith/compiler/emit: the only implementation of run-time type guards and unboxing (rules R1 / R1′).
// Input is a boxed value (i64 Value, or a REP_REF pointer) and a full target ProgramTypeId: unions / deferred types expand recursively into atomic tests
// (null, undefined, number, boolean, string, array, function, preorder intervals of nominal classes, heap pointer of structural objects, exact type_id of runtime built-in objects),
// combined into "the value is one of these", throwing TypeError when not; then unbox to the target representation. Adapter entries (this and parameters of mthunk / cthunk),
// convert.check, checked rep.unbox and runtime bindings (m5-rt-bindings.ts, m5-native-app.ts) all call only this.

import { type LitValue, TY_BOOLEAN, TY_NUMBER, LIT_BIGINT, LIT_BOOLEAN, LIT_NUMBER, LIT_STRING } from "../../hir/types/types.ts";
import { entryOf } from "../../hir/types/subtype.gen.ts";
import { MTY_BOOLEAN, MTY_NUMBER, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_U32, REP_VALUE } from "../../mir/ir/ops.ts";
import { CLS_VOID, classOf, guardCtxOf, type TypeLookup } from "../../mir/ir/type-class.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { DOUBLE_OFFSET, TYPE_BOXED_I32, HF_STATIC, HF_READ_ONLY, IMMORTAL_COUNT, LL_TYPE_INFO, OFF_BOX_VALUE, TYPE_ASCII_STRING, TYPE_NUMBER_ARRAY, TYPE_UTF8_STRING, TYPE_VALUE_ARRAY, TYPE_BIGINT, TYPE_INFO_PREORDER_FIELD, LL_STRING_HEADER, STRING_HEADER_HASH_FIELD,
  OBJECT_KIND_CLOSURE, TYPE_NATIVE_FUNCTION, TYPE_INFO_KIND_FIELD, VAL_NULL } from "../ir/m5-abi.gen.ts";
import { RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import { i64Lit, TBAA_SLOT, type CodeGen } from "./m5-codegen.ts";
import { CG_ARRAY_GET, CG_STRING_HASH, TYPE_COUNT, TYPE_INFOS, llGlobal, sym } from "../ir/m5-mangle.ts";
import { HASH_DISPATCH_MIN_KEYS, stringHashI32 } from "../../mir/lowering/switch-dispatch.ts";
import { type GuardAtoms, type GuardCtx, guardRestriction, guardStorageAtoms } from "../../mir/analysis/type-guards.gen.ts";
import { splitF64 } from "../../hir/tree/ops.ts";
import { NUM_PRE, NUM_PRE_END } from "../ir/m5-unit.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

/** Tuple guard: at least `required` elements, fixed slots (optional ones also take undefined), rest elements. */
export interface TupleGuard<A> { required: number; fixed: A[]; rest?: A }

/** Atomic tests of an expanded target type. `any` = unknown (unknown, type parameters, runtime tokens, ...), not checked. */
export interface TypeAtoms {
  readonly tuples: TupleGuard<TypeAtoms>[];
  readonly literals: LitValue[];
  any: boolean;
  nul: boolean;
  undef: boolean;
  num: boolean;
  bool: boolean;
  str: boolean;
  arr: boolean;
  fn: boolean;
  /**
   * Structural object types (`{ x: number }`, bodies of user interfaces): heap objects, i.e. not numbers / booleans (scalar tags), BigInt or 64-bit boxes;
   * strings, arrays and functions are accepted as TS structural assignability allows. `{}` (the non-nullish top type) is not here:
   * it takes any non-nullish value and expands to number / boolean / heap.
   */
  obj: boolean;
  nonPrimitive: boolean;
  /** Heap objects (intersections, buffers, runtime-internal classes, and REP_REF's own requirement): any heap pointer. */
  heap: boolean;
  /** DefKeys of nominal classes: checked by preorder interval. */
  readonly classes: string[];
  /** Each group is a conjunction, alternative to the other atoms. */
  readonly intersections: TypeAtoms[][];
  /** Exact type_id of runtime built-in objects (`ObjectPtr<T>` of runtime bindings, m5-rt-bindings.ts). */
  readonly typeIds: number[];
}

export function emptyAtoms(): TypeAtoms {
  return { tuples: [], literals: [], any: false, nul: false, undef: false, num: false, bool: false, str: false, arr: false, fn: false, obj: false, nonPrimitive: false, heap: false, classes: [], typeIds: [], intersections: [] };
}

function expandAtoms(ctx: GuardCtx<number>, g: GuardAtoms, t: number): TypeAtoms {
  if (g.errors.length > 0) throw new MirIce("", -1, `atomsOf(#${t}): ${g.errors.join("; ")}`);
  const out = emptyAtoms();
  for (const flag of g.flags) out[flag] = true;
  if (out.any) return out;
  pushAll(out.literals, g.literals);
  pushAll(out.classes, g.classes);
  pushAll(out.typeIds, g.typeIds);
  for (const tup of g.tuples) {
    out.tuples.push({
      required: tup.required,
      fixed: tup.fixed.map((slot) => {
        const a = expandAtoms(ctx, guardStorageAtoms(ctx, tup.path, slot.type), slot.type);
        if (slot.optional) a.undef = true;
        return a;
      }),
      ...(tup.rest !== undefined ? { rest: expandAtoms(ctx, guardStorageAtoms(ctx, tup.path, tup.rest), tup.rest) } : {}),
    });
  }
  for (const inter of g.intersections) {
    out.intersections.push(inter.members.map((m) => expandAtoms(ctx, guardStorageAtoms(ctx, inter.path, m), m)));
  }
  return out;
}

interface CachedTypeGuard {
  readonly row: GuardAtoms;
  readonly atoms: TypeAtoms;
  readonly tag: number | undefined;
}

const typeAtomsCache = new WeakMap<TypeLookup, Map<number, CachedTypeGuard>>(); // detour-ok: pure memoization of immutable ProgramTypeId guard expansion

function cachedGuardOf(types: TypeLookup, t: number): CachedTypeGuard {
  let byType = typeAtomsCache.get(types);
  if (byType === undefined) {
    byType = new Map<number, CachedTypeGuard>(); // detour-ok: per-TypeLookup ProgramTypeId guard expansion cache
    typeAtomsCache.set(types, byType);
  }
  const hit = byType.get(t);
  if (hit !== undefined) return hit;
  const ctx = guardCtxOf(types);
  const row = guardStorageAtoms(ctx, [], t);
  const atoms = expandAtoms(ctx, row, t);
  const tag = t >= 0 ? entryOf(types, t)?.tag : undefined;
  const entry: CachedTypeGuard = { row, atoms, tag };
  byType.set(t, entry);
  return entry;
}

interface LiteralSummary {
  readonly hashed: readonly string[] | undefined;
  readonly intRuns: readonly (readonly [number, number])[];
}

const EMPTY_LITERAL_SUMMARY: LiteralSummary = { hashed: undefined, intRuns: [] };
const literalSummaryCache = new WeakMap<readonly LitValue[], LiteralSummary>(); // detour-ok: pure memoization of literal union intRuns and hashed string sets

function literalSummaryOf(literals: readonly LitValue[]): LiteralSummary {
  if (literals.length === 0) return EMPTY_LITERAL_SUMMARY;
  const hit = literalSummaryCache.get(literals);
  if (hit !== undefined) return hit;
  let strSet: Set<string> | undefined;
  const ints: Array<number> = [];
  for (const lit of literals) {
    if (lit.kind === LIT_STRING && literals.length >= HASH_DISPATCH_MIN_KEYS) {
      if (strSet === undefined) strSet = new Set<string>(); // detour-ok: deduplicate string literals for hash switch
      strSet.add(lit.value);
    } else if (lit.kind === LIT_NUMBER && Number.isInteger(lit.value) && lit.value >= 0 && lit.value < 0x7fffffff) {
      ints.push(lit.value);
    }
  }
  const hashed = strSet !== undefined && strSet.size >= HASH_DISPATCH_MIN_KEYS ? [...strSet] : undefined;
  const runs: [number, number][] = [];
  if (ints.length > 0) {
    ints.sort((a, b) => a - b);
    for (const v of ints) {
      const last = runs[runs.length - 1];
      if (last === undefined || v > last[1] + 1) runs.push([v, v]);
      else if (v === last[1] + 1) last[1] = v;
    }
  }
  const summary: LiteralSummary = { hashed, intRuns: runs };
  literalSummaryCache.set(literals, summary);
  return summary;
}

/** Expands a target type into atomic tests (delegates to the Lean-proven `guardStorageAtoms` of type-guards.gen.ts; unknown constructs throw MirIce). */
export function atomsOf(types: TypeLookup, t: number): TypeAtoms {
  return cachedGuardOf(types, t).atoms;
}

/** BigIntObject<[u64]> in read-only storage; reflective field predicates have only a heap parameter. */
function bigintConstant(cg: CodeGen, digits: string): string {
  const value = BigInt(digits);
  const name = `bigint.literal.${value}`;
  const global = llGlobal(name);
  if (cg.unit.isDefined(name)) return global;
  const limbs: string[] = [];
  for (let mag = value < 0n ? -value : value; mag !== 0n; mag >>= 64n) {
    limbs.push(`i64 ${i64Lit(mag)}`);
  }
  const array = `[${limbs.length} x i64]`;
  const layout = `{ i32, i32, i32, i32, ${array} }`;
  const flags = TYPE_BIGINT | HF_STATIC | HF_READ_ONLY;
  const data = `{ i32 ${IMMORTAL_COUNT}, i32 ${flags}, i32 ${value < 0n ? 1 : 0}, i32 ${limbs.length}, ${array} [${limbs.join(", ")}] }`;
  cg.unit.defineGlobal(name, `${global} = private unnamed_addr constant ${layout} ${data}, align 8`);
  return global;
}

/** Classify an already validated heap type id; table access is bounded even for native functions. */
function callableTypePredicate(cg: CodeGen, tid: string): string {
  const count = cg.assign(`load i32, ptr ${cg.unit.useExternData(TYPE_COUNT, "i32")}, align 4`);
  const inb = cg.assign(`icmp ult i32 ${tid}, ${count}`);
  const safe = cg.assign(`select i1 ${inb}, i32 ${tid}, i32 0`);
  const kp = cg.assign(`getelementptr inbounds [0 x ${LL_TYPE_INFO}], ptr ${cg.unit.useExternData(TYPE_INFOS, `[0 x ${LL_TYPE_INFO}]`)}, i64 0, i32 ${safe}, i32 ${TYPE_INFO_KIND_FIELD}`);
  const kind = cg.assign(`load i32, ptr ${kp}, align 4`);
  const closure = cg.assign(`icmp eq i32 ${kind}, ${OBJECT_KIND_CLOSURE}`);
  const generated = cg.assign(`and i1 ${inb}, ${closure}`);
  const native = cg.assign(`icmp eq i32 ${tid}, ${TYPE_NATIVE_FUNCTION}`);
  return cg.assign(`or i1 ${native}, ${generated}`);
}

/** The Value bit pattern of a number literal: its f64 bits plus the NaN-box offset. */
export function numberPattern(v: number): string {
  const { lo, hi } = splitF64(v);
  const bits = (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
  return i64Lit(bits + DOUBLE_OFFSET);
}

function callRt(cg: CodeGen, fn: string, args: string): string {
  return cg.assign(`call zeroext i1 ${cg.unit.useRt(fn)}(${args})`);
}

/**
 * Checks that boxed value `boxed` (i64) is in `atoms`, throwing TypeError if not (cg.guard). Atom sets with `any` emit nothing.
 */
export function emitAtomsCheck(cg: CodeGen, boxed: string, atoms: TypeAtoms, numberTarget = false): void {
  if (!atoms.any) cg.guard(atomsPredicate(cg, boxed, atoms), RAISE_TYPE_ERROR,
    numberTarget ? { boxed, ifUndefined: "TypeError: expected a number, got undefined" } : undefined);
}

/** Enter only for array objects. All element reads reuse the boxed array accessor. */
function tuplePredicate(cg: CodeGen, boxed: string, array: string, tuple: TupleGuard<TypeAtoms>): string {
  const fail = cg.newLabel("tuple.fail"), ok = cg.newLabel("tuple.ok"), done = cg.newLabel("tuple.done");
  const require = (condition: string): void => {
    const next = cg.newLabel("tuple.next");
    cg.enterIf(condition, next, fail);
  };
  require(array);
  const ptr = cg.assign(`inttoptr ${cg.codec.word} ${boxed} to ptr`);
  const len = cg.assign(`call i32 ${cg.unit.useRt("lithrt_array_length")}(ptr ${cg.heap()}, ptr ${ptr})`);
  const min = cg.assign(`icmp uge i32 ${len}, ${tuple.required}`);
  require(min);
  if (!tuple.rest) {
    const max = cg.assign(`icmp ule i32 ${len}, ${tuple.fixed.length}`);
    require(max);
  }
  const check = (index: string, atoms: TypeAtoms): void => {
    const value = cg.tmp();
    const get = cg.unit.useExternFn(CG_ARRAY_GET, cg.codec.word, ["ptr", "ptr", "double"]);
    cg.line(`${value} = call ${cg.codec.word} ${get}(ptr ${cg.heap()}, ptr ${ptr}, double ${index})`);
    require(atomsPredicate(cg, value, atoms));
  };
  for (const [i, atoms] of tuple.fixed.entries()) {
    if (atoms.any) continue;
    if (i >= tuple.required) {
      const present = cg.tmp(), next = cg.newLabel("tuple.present");
      cg.line(`${present} = icmp ugt i32 ${len}, ${i}`);
      cg.enterIf(present, next, ok);
    }
    check(`${i}.0`, atoms);
  }
  if (tuple.rest && !tuple.rest.any) {
    const start = cg.curLabel, loop = cg.newLabel("tuple.loop"), body = cg.newLabel("tuple.body");
    const step = cg.newLabel("tuple.step"), index = cg.tmp(), next = cg.tmp(), present = cg.tmp(), dbl = cg.tmp();
    cg.continueAt(loop);
    cg.line(`${index} = phi i32 [ ${tuple.fixed.length}, %${start} ], [ ${next}, %${step} ]`);
    cg.line(`${present} = icmp ult i32 ${index}, ${len}`);
    cg.enterIf(present, body, ok);
    cg.line(`${dbl} = uitofp i32 ${index} to double`);
    check(dbl, tuple.rest);
    cg.continueAt(step);
    cg.line(`${next} = add i32 ${index}, 1`);
    cg.line(`br label %${loop}`);
  } else cg.line(`br label %${ok}`);
  cg.startLabel(ok);
  cg.line(`br label %${done}`);
  cg.startLabel(fail);
  cg.continueAt(done);
  return cg.assign(`phi i1 [ true, %${ok} ], [ false, %${fail} ]`);
}

export function atomsPredicate(cg: CodeGen, boxed: string, atoms: TypeAtoms): string {
  if (atoms.any) return "true";
  const boxedInt = cg.codec.narrow && atoms.num;
  // Many string literals: one header-hash switch and one equality on the string (stringMember) instead of one call per literal
  const { hashed, intRuns } = literalSummaryOf(atoms.literals);
  const heapAtoms = boxedInt || hashed !== undefined || atoms.obj || atoms.nonPrimitive || atoms.str || atoms.arr || atoms.tuples.length > 0 || atoms.fn || atoms.heap || atoms.classes.length > 0 || atoms.typeIds.length > 0;
  const imm: string[] = [];
  const test = (cond: string): void => {
    const t = cg.assign(`${cond}`);
    imm.push(t);
  };
  if (atoms.nul && atoms.undef) test(cg.codec.nullish(cg, boxed));
  else if (atoms.nul) test(`icmp eq ${cg.codec.word} ${boxed}, ${VAL_NULL}`);
  else if (atoms.undef) test(`icmp eq ${cg.codec.word} ${boxed}, ${cg.codec.undef}`);
  if (atoms.num) imm.push(cg.immediateNumber(boxed));
  if (atoms.bool) {
    const s = cg.assign(`and ${cg.codec.word} ${boxed}, ${cg.codec.narrow ? -5 : -2}`);
    test(`icmp eq ${cg.codec.word} ${s}, ${cg.codec.no}`);
  }
  // Literal atoms compare bit patterns: booleans and numbers are canonical in a Value, so an `icmp` is the whole test
  // (±0 are two patterns); integer literals in runs (enum-like `kind` unions of tens of members) share one range test; only
  // strings and bigints need the runtime's equality.
  const testNum = (v: number): void => {
    test(`icmp eq i64 ${boxed}, ${numberPattern(v)}`);
    if (v === 0) test(`icmp eq i64 ${boxed}, ${numberPattern(-0)}`);
  };
  for (const lit of atoms.literals) {
    switch (lit.kind) {
      case LIT_BOOLEAN: test(`icmp eq ${cg.codec.word} ${boxed}, ${lit.value ? cg.codec.yes : cg.codec.no}`); break;
      case LIT_NUMBER:
        if (cg.codec.narrow) {
          // A literal can have either numeric tag. Compare in the value domain.
          const { lo, hi } = splitF64(lit.value);
          const constant = cg.box(cg.numberHex(lo, hi), REP_F64);
          imm.push(callRt(cg, "lithrt_value_strict_equals", `ptr ${cg.heap()}, i32 ${boxed}, i32 ${constant}`));
        } else if (Number.isInteger(lit.value) && lit.value >= 0 && lit.value < 0x7fffffff) break;
        else if (Number.isNaN(lit.value)) break; // NaN equals nothing (strict equality)
        else testNum(lit.value);
        break;
      case LIT_STRING:
        if (hashed !== undefined) break;
        imm.push(callRt(cg, "lithrt_value_strict_equals", `ptr ${cg.heap()}, ${cg.codec.word} ${boxed}, ${cg.codec.word} ${cg.box(cg.unit.strConst(lit.value), REP_REF)}`));
        break;
      case LIT_BIGINT:
        imm.push(callRt(cg, "lithrt_value_strict_equals", `ptr ${cg.heap()}, ${cg.codec.word} ${boxed}, ${cg.codec.word} ${cg.box(bigintConstant(cg, lit.value), REP_REF)}`));
        break;
    }
  }
  if (!cg.codec.narrow && intRuns.length > 0) {
    let range: { isNum: string; i: string } | undefined;
    for (const [lo, hi] of intRuns) {
      if (hi - lo < 2) { for (let v = lo; v <= hi; v++) testNum(v); continue; }
      if (range === undefined) {
        // the int32 the number truncates to, and whether it is that integer exactly (±0 included); garbage for non-numbers is masked by isNum
        const isNum = cg.immediateNumber(boxed);
        const d = cg.unboxNumber(boxed);
        const i = cg.tmp();
        const back = cg.tmp();
        const exact = cg.tmp();
        const both = cg.tmp();
        cg.line(`${i} = call i32 ${cg.unit.useExternFn("llvm.fptosi.sat.i32.f64", "i32", ["double"])}(double ${d})`);
        cg.line(`${back} = sitofp i32 ${i} to double`);
        cg.line(`${exact} = fcmp oeq double ${back}, ${d}`);
        cg.line(`${both} = and i1 ${isNum}, ${exact}`);
        range = { isNum: both, i };
      }
      const off = cg.tmp();
      const inRun = cg.tmp();
      const t = cg.tmp();
      cg.line(`${off} = sub i32 ${range.i}, ${lo}`);
      cg.line(`${inRun} = icmp ule i32 ${off}, ${hi - lo}`);
      cg.line(`${t} = and i1 ${range.isNum}, ${inRun}`);
      imm.push(t);
    }
  }
  for (const members of atoms.intersections) {
    let all = "true";
    for (const member of members) {
      const matches = atomsPredicate(cg, boxed, member);
      const both = cg.assign(`and i1 ${all}, ${matches}`);
      all = both;
    }
    imm.push(all);
  }
  const immOk = cg.anyOf(imm);
  if (!heapAtoms) return immOk;
  // Heap objects: check heap pointer first, then kind / type number (the object header is not read for non-heap pointers)
  const start = cg.curLabel;
  const heapLbl = cg.newLabel("tc.heap");
  const objLbl = cg.newLabel("tc.obj");
  const done = cg.newLabel("tc.done");
  cg.line(`br i1 ${immOk}, label %${done}, label %${heapLbl}`);
  cg.startLabel(heapLbl);
  const isHeap = cg.codec.isHeap(cg, boxed);
  cg.enterIf(isHeap, objLbl, done);
  let objOk: string;
  if (atoms.heap) objOk = "true";
  else {
    const parts: string[] = [];
    const ptr = cg.assign(`inttoptr ${cg.codec.word} ${boxed} to ptr`);
    const tid = cg.typeId(ptr);
    // Strings / arrays are tested by the type number in the header (as is_string in runtime object/value.rs and is_kind in object/array.rs: strings are 1-3, arrays are Value / Number
    // storage), without calling lithrt_value_is_string / array
    if (boxedInt) parts.push(cg.typeIdIn(tid, TYPE_BOXED_I32));
    if (atoms.str) parts.push(cg.typeIdIn(tid, TYPE_ASCII_STRING, TYPE_UTF8_STRING));
    if (hashed !== undefined) {
      const isStr = cg.typeIdIn(tid, TYPE_ASCII_STRING, TYPE_UTF8_STRING);
      const from = cg.curLabel, member = cg.newLabel("tc.strset"), join = cg.newLabel("tc.strset.done");
      cg.enterIf(isStr, member, join);
      const hit = stringMember(cg, ptr, hashed);
      const end = cg.curLabel;
      cg.continueAt(join);
      const r = cg.assign(`phi i1 [ false, %${from} ], [ ${hit}, %${end} ]`);
      parts.push(r);
    }
    if (atoms.arr || atoms.tuples.length > 0) {
      const array = cg.typeIdIn(tid, TYPE_VALUE_ARRAY, TYPE_NUMBER_ARRAY);
      if (atoms.arr) parts.push(array);
      else for (const tuple of atoms.tuples) parts.push(tuplePredicate(cg, boxed, array, tuple));
    }
    if (atoms.fn) {
      const inline = callableTypePredicate(cg, tid);
      if (cg.unit.hot) {
        // The program's own closure types are answered inline; only a type outside its table (registered at run time by a
        // hot patch) asks the runtime
        const from = cg.curLabel, slow = cg.newLabel("tc.fn.rt"), join = cg.newLabel("tc.fn");
        cg.line(`br i1 ${inline}, label %${join}, label %${slow}`);
        cg.startLabel(slow);
        const viaRt = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_value_is_function")}(ptr ${cg.heap()}, ${cg.codec.word} ${boxed})`);
        cg.continueAt(join);
        const callable = cg.assign(`phi i1 [ true, %${from} ], [ ${viaRt}, %${slow} ]`);
        parts.push(callable);
      } else parts.push(inline);
    }
    if (atoms.obj || atoms.nonPrimitive) parts.push(cg.emitIsJsObjectHeader(tid, atoms.obj));
    if (atoms.classes.length > 0 || atoms.typeIds.length > 0) {
      const numbering = cg.unit.numbering;
      const exact = [...atoms.typeIds];
      const ranges = atoms.classes.filter(key => {
        const id = numbering?.leafTypeId(key);
        if (id === undefined) return true;
        exact.push(id);
        return false;
      });
      for (const id of exact) parts.push(cg.typeIdIn(tid, id));
      if (ranges.length > 0) {
        // TypeInfo is read only for type numbers inside the table (reserved numbers such as native functions are outside); outside is no class
        const cnt = cg.tmp();
        const inb = cg.tmp();
        const raw = cg.tmp();
        cg.line(`${cnt} = load i32, ptr ${cg.unit.useExternData(TYPE_COUNT, "i32")}, align 4`);
        cg.line(`${inb} = icmp ult i32 ${tid}, ${cnt}`);
        const safe = cg.tmp();
        if (!cg.unit.hot) cg.line(`${safe} = select i1 ${inb}, i32 ${tid}, i32 0`);
        const prep = cg.tmp();
        const infos = cg.unit.useExternData(TYPE_INFOS, `[0 x ${LL_TYPE_INFO}]`);
        const load = (id: string) => {
          cg.line(`${prep} = getelementptr inbounds [0 x ${LL_TYPE_INFO}], ptr ${infos}, i64 0, i32 ${id}, i32 ${TYPE_INFO_PREORDER_FIELD}`);
          cg.line(`${raw} = load i32, ptr ${prep}, align 4`);
          return raw;
        };
        const pre = cg.unit.hot ? metadataWord(cg, tid, inb, layoutEntry(cg.unit, "lith_hot_preorder"), load) : load(safe);
        for (const c of ranges) {
          const [d, w, inr, ok] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
          const l = cg.number(NUM_PRE, c, "", sym.pre(c));
          const h = cg.number(NUM_PRE_END, c, "", sym.preEnd(c));
          cg.line(`${d} = sub i32 ${pre}, ${l}`);
          cg.line(`${w} = sub i32 ${h}, ${l}`);
          cg.line(`${inr} = icmp ult i32 ${d}, ${w}`);
          cg.line(`${ok} = and i1 ${cg.unit.hot ? "true" : inb}, ${inr}`);
          parts.push(ok);
        }
      }
    }
    objOk = cg.anyOf(parts);
  }
  const objEnd = cg.curLabel;
  cg.continueAt(done);
  return cg.assign(`phi i1 [ true, %${start} ], [ false, %${heapLbl} ], [ ${objOk}, %${objEnd} ]`);
}

/**
 * The single entry: checks value `text` (representation `fromRep`: i64 of REP_VALUE or a REP_REF pointer) against target type `targetType`, then unboxes to `targetRep`.
 * When the target is a narrow representation (f64 / bool / ref / machine types) and the type is unknown, at least that representation is checked (number / boolean / heap object).
 */
export function emitTypeCheckAndUnbox(
  cg: CodeGen, types: TypeLookup, text: string, fromRep: number, targetType: number, targetRep: number, optional = false, held = false,
): string {
  const boxed = emitTypeCheck(cg, types, text, fromRep, targetType, targetRep, optional, held);
  return unboxTo(cg, boxed, fromRep, text, targetRep);
}

/** The type to check an incoming value against for a parameter, rest element or type argument declared `type`. A lone `void` only says nobody wants the value, not that there is none, like a `void` return:
 *  nothing is checked (0). A union of `void` with other types is checked. */
export function argumentType(types: TypeLookup, type: number): number {
  return classOf(types, type) === CLS_VOID ? 0 : type;
}

/** What a tuple still guarantees while the program holds it: that it is an array. An alias of another array type can have changed its
 *  length and elements since it was checked, and every access looks at the header for the storage and checks the element where it is used. */
function heldAtoms(atoms: TypeAtoms): TypeAtoms {
  if (atoms.tuples.length === 0 && atoms.intersections.length === 0) return atoms;
  return { ...atoms, arr: atoms.arr || atoms.tuples.length > 0, tuples: [], intersections: atoms.intersections.map(members => members.map(heldAtoms)) };
}

/** `held`: the value did not enter here, it is only unboxed (rep.unbox); see heldAtoms.
 *  The checking half of emitTypeCheckAndUnbox: returns the checked boxed value (REP_VALUE text); the caller unboxes by target representation. */
export function emitTypeCheck(
  cg: CodeGen, types: TypeLookup, text: string, fromRep: number, targetType: number, targetRep: number, optional = false, held = false,
): string {
  if (fromRep !== REP_VALUE && fromRep !== REP_REF) throw new Error(`emitTypeCheckAndUnbox: from rep ${fromRep}`);
  const boxed = fromRep === REP_REF ? cg.box(text, REP_REF) : text;
  const { row, atoms: baseAtoms, tag } = cachedGuardOf(types, targetType);
  const declared = optional && !baseAtoms.undef ? { ...baseAtoms, undef: true } : baseAtoms;
  const atoms = held ? heldAtoms(declared) : declared;
  // A numeric representation alone does not imply a plain number target (e.g. literal unions).
  const numberTarget = !optional && (targetType === MTY_NUMBER || tag === TY_NUMBER);
  const boolTarget = !optional && (targetType === MTY_BOOLEAN || tag === TY_BOOLEAN);
  emitAtomsCheck(cg, boxed, atoms, numberTarget);
  const restriction = guardRestriction(row, targetRep, optional);
  const need = (numberTarget && (targetRep === REP_F64 || targetRep === REP_I32 || targetRep === REP_F32)) ||
    (boolTarget && targetRep === REP_BOOL)
    ? undefined
    : restriction;
  if (need !== undefined) {
    // After inlining the declared type can still admit undefined. The unbox guard then reports the mismatch.
    const own = expandAtoms(guardCtxOf(types), need, targetType);
    const storage = held ? heldAtoms(own) : own;
    emitAtomsCheck(cg, boxed, storage, storage.num);
  }
  return boxed;
}

/** Unboxes a checked boxed value into the target representation (i64 reads the 8 bytes of the scalar box; on 32-bit targets other numbers go through the narrow codec; else i32 through double with saturating truncation, f32 with fptrunc). */
export function unboxTo(cg: CodeGen, boxed: string, fromRep: number, original: string, rep: number): string {
  if (rep === REP_VALUE) return boxed;
  if (rep === REP_REF) {
    if (fromRep === REP_REF) return original;
    return cg.assign(`inttoptr ${cg.codec.word} ${boxed} to ptr`);
  }
  if (rep === REP_BOOL) {
    return cg.assign(`icmp eq ${cg.codec.word} ${boxed}, ${cg.codec.yes}`);
  }
  if (rep === REP_I64) return loadBoxedSlot(cg, boxed, "i64");
  if (rep === REP_F64) return cg.unboxNumber(boxed);
  if (cg.codec.narrow) return cg.codec.unboxNumber32(cg, boxed, rep);
  const d = cg.unboxNumber(boxed);
  const out = cg.tmp();
  if (rep === REP_F32) cg.line(`${out} = fptrunc double ${d} to float`);
  else if (rep === REP_I32) cg.line(`${out} = call i32 ${cg.unit.useExternFn("llvm.fptosi.sat.i32.f64", "i32", ["double"])}(double ${d})`);
  else if (rep === REP_U32) cg.line(`${out} = call i32 ${cg.unit.useExternFn("llvm.fptoui.sat.i32.f64", "i32", ["double"])}(double ${d})`);
  else throw new Error(`unboxTo: rep ${rep}`);
  return out;
}

/** Reads the slot of a checked 8-byte scalar box: 64-bit integers as i64, runtime handles (addresses) directly as ptr, with no ptrtoint / inttoptr in between. */
export function loadBoxedSlot(cg: CodeGen, boxed: string, ll: "i64" | "ptr"): string {
  return cg.assign(`load ${ll}, ptr ${boxedI64Slot(cg, boxed)}, align ${ll === "i64" ? 8 : cg.codec.align}`);
}

/** Slot address of a checked 8-byte scalar box (TYPE_BOXED_I64): unboxing reads it, consuming a linear handle writes 0 to it (m5-rt-bindings.ts). */
export function boxedI64Slot(cg: CodeGen, boxed: string): string {
  const p = cg.tmp();
  const slot = cg.tmp();
  cg.line(`${p} = inttoptr ${cg.codec.word} ${boxed} to ptr`);
  cg.line(`${slot} = getelementptr inbounds i8, ptr ${p}, i64 ${OFF_BOX_VALUE}`);
  return slot;
}

/** `string.hash` of the string pointer `s` (i32): the StringHeader hash field; a header still holding 0 (not computed yet) is
 *  hashed from the code units by the support unit (the result equals the runtime's hash and switch-dispatch.ts stringHash). */
export function emitStringHash(cg: CodeGen, s: string): string {
  const [hp, h0, zero, slowH, h] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
  const from = cg.curLabel, slow = cg.newLabel("strhash.slow"), join = cg.newLabel("strhash");
  cg.line(`${hp} = getelementptr inbounds ${LL_STRING_HEADER}, ptr ${s}, i32 0, i32 ${STRING_HEADER_HASH_FIELD}`);
  cg.line(`${h0} = load i32, ptr ${hp}, align 4, ${TBAA_SLOT}`);
  cg.line(`${zero} = icmp eq i32 ${h0}, 0`);
  cg.enterIf(zero, slow, join);
  cg.line(`${slowH} = call i32 ${cg.unit.useExternFn(CG_STRING_HASH, "i32", ["ptr", "ptr"])}(ptr ${cg.heap()}, ptr ${s})`);
  cg.continueAt(join);
  cg.line(`${h} = phi i32 [ ${h0}, %${from} ], [ ${slowH}, %${slow} ]`);
  return h;
}

/** Whether the string pointer `s` equals one of the distinct `keys` (i1): a switch on the hash picks the only candidate and one
 *  lithrt_string_equals confirms it; keys whose hashes collide compare in turn (switch-dispatch.ts has the MIR form). */
function stringMember(cg: CodeGen, s: string, keys: readonly string[]): string {
  const groups = new Map<number, string[]>();
  for (const key of keys) {
    const h = stringHashI32(key);
    const list = groups.get(h);
    if (list === undefined) groups.set(h, [key]);
    else list.push(key);
  }
  const h = emitStringHash(cg, s);
  const no = cg.newLabel("strset.no"), confirm = cg.newLabel("strset.eq"), done = cg.newLabel("strset.end");
  const arms = [...groups].map(([value, ks]) => ({ value, ks, label: cg.newLabel("strset.h") }));
  cg.line(`switch i32 ${h}, label %${no} [ ${arms.map((a) => `i32 ${a.value}, label %${a.label}`).join(" ")} ]`);
  const lits: string[] = [];
  const results: string[] = [`[ false, %${no} ]`];
  const equals = (lit: string): string => callRt(cg, "lithrt_string_equals", `ptr ${cg.heap()}, ptr ${s}, ptr ${lit}`);
  for (const arm of arms) {
    cg.startLabel(arm.label);
    if (arm.ks.length === 1) {
      lits.push(`[ ${cg.unit.strConst(arm.ks[0]!)}, %${arm.label} ]`);
      cg.line(`br label %${confirm}`);
      continue;
    }
    let any = "false";
    for (const key of arm.ks) {
      const eq = equals(cg.unit.strConst(key));
      const o = cg.assign(`or i1 ${any}, ${eq}`);
      any = o;
    }
    results.push(`[ ${any}, %${cg.curLabel} ]`);
    cg.line(`br label %${done}`);
  }
  cg.startLabel(no);
  cg.line(`br label %${done}`);
  if (lits.length > 0) {
    cg.startLabel(confirm);
    const lit = cg.assign(`phi ptr ${lits.join(", ")}`);
    results.push(`[ ${equals(lit)}, %${confirm} ]`);
    cg.line(`br label %${done}`);
  }
  cg.startLabel(done);
  return cg.assign(`phi i1 ${results.join(", ")}`);
}
