import type { ParameterInfo } from "../../mir/ir/type-class.ts";
// @typelith/compiler/emit: emission of `lith:internal:runtime` calls (the std <-> runtime boundary).
// Calls of std into `lith:internal:runtime` functions are ordinary direct calls (`call`) in HIR / MIR, represented by the TS declaration; emission maps them to `lithrt_*` entries by
// lith-abi's AbiManifestV1, adding implicit arguments and converting:
//   - `iso: *mut Isolate` -> %iso, `heap: *mut Heap` -> the current heap, `birth: u32` -> 0 (BIRTH_REGISTER_ZCT);
//   - `out: *mut T` of entries returning Status -> an out parameter on the stack; non-zero status takes the exception path (out not read), else it is read as the result;
//   - number arguments (number -> u32 / i32 / usize / u8 ...) are truncated, `*const u8` (data of Bytes) -> BytesObject.data;
//   - results: a Value is checked for the exception sentinel, object pointers for non-null, integers converted to double;
//   - 64-bit tokens: when the TS declaration is a token interface of `lith:internal:runtime` and the Rust type is a 64-bit integer / handle (`u64` TimerId, `PortId`,
//     `DetachedHandle`, `*mut IsolateReference`), the value is an 8-byte scalar box (TYPE_BOXED_I64, checked and unboxed through the one guard of m5-type-check.ts),
//     not a double; linear handles (Rust types `DetachedHandle`, `OwnedIsolateReference`, defined in lith-abi) are checked non-zero before consumption and the slot is zeroed on consumption,
//     so consuming the same handle twice throws TypeError instead of freeing twice.
// Interface types declared by `lith:internal:runtime` (Table, Bytes, Timer / Port tokens, ...) are all Value in dev (type-class.ts): object pointers pass as
// heap references, 64-bit tokens in scalar boxes (above); unsupported types are an ICE.

import { REP_BOOL, REP_F64, REP_I64, REP_REF, REP_VALUE, REP_VOID } from "../../mir/ir/ops.ts";
import { TY_BIGINT } from "../../hir/types/types.ts";
import type { DirectSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { OFF_BYTES_DATA, TYPE_BYTES, TYPE_MAP, TYPE_RECORD, TYPE_SET } from "../ir/m5-abi.gen.ts";
import { i64Lit } from "../functions/m5-codegen.ts";
import { admitsNullish, isRtTokenType } from "../../mir/ir/type-class.ts";
import { MTY_NUMBER } from "../../mir/ir/ops.ts";
import { boxedI64Slot, emitAtomsCheck, emitTypeCheck, emitTypeCheckAndUnbox, loadBoxedSlot, emptyAtoms, unboxTo, type TypeAtoms } from "../functions/m5-type-check.ts";
import { RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import type { FuncEmitter } from "../functions/m5-function.ts";

export { RT_BINDINGS_MODULE } from "../../mir/ir/type-class.ts";

export type { AbiEntry } from "./rt-signature.ts";
import { fixedInteger, INT_TYPES, isPointerHandle, type AbiEntry, rtSignature } from "./rt-signature.ts";

/**
 * Emits a call of `name` of `lith:internal:runtime`; `args` are argument texts already converted to the TS declaration representation (`sig`). Returns the result text (representation sig.ret),
 * "" for void. `retType` is the declared TS return type (program type): when Rust returns `Value` and the declaration is narrow, it is checked-unboxed by it (R1 / R1').
 */
export function emitRtCall(
  fe: FuncEmitter, entry: AbiEntry, sig: DirectSig, retType: number, argTypes: readonly ParameterInfo[], args: readonly string[],
): string {
  const cg = fe.cg;
  const pointerWidth = cg.codec.width;

  const texts: string[] = [];
  let k = 0;
  let outPtr: { readonly p: string; readonly type: string } | undefined;
  const next = (): { readonly text: string; readonly rep: number } => {
    if (k >= args.length) throw fe.ice(`${entry.symbol}: fewer arguments than AbiManifestV1 declares`);
    const r = { text: args[k]!, rep: sig.params[k]! };
    k++;
    return r;
  };
  for (const a of entry.params) {
    if (a.role === "isolate") { texts.push("%iso"); continue; }
    if (a.role === "heap") { texts.push(cg.heap()); continue; }
    if (a.role === "birth") { texts.push("0"); continue; }
    if (a.role === "out") {
      const t = fixedInteger(a.kind, pointerWidth);
      const ll = outSlotLl(t, cg.codec.word);
      if (ll === undefined) throw fe.ice(`${entry.symbol}: out parameter of type ${t} is not supported in dev`);
      const p = `%rtout${cg.tmp().slice(1)}`;
      cg.prologue.push(`  ${p} = alloca ${ll}, align 8`);
      texts.push(p);
      outPtr = { p, type: t };
      continue;
    }
    const v = next();
    if (a.kind === "f64" || a.kind === "f32") {
      texts.push(cg.floatCast(v.text, cg.codec.numberType, a.kind === "f32" ? "float" : "double"));
      continue;
    }
    if (a.kind === "bool") { texts.push(v.text); continue; }
    if (a.kind === "Value") { texts.push(v.text); continue; }
    if (a.kind === "ObjectPtr") {
      // Object pointers are checked for the exact kind by the Rust object type (type_id of Bytes / Table / buffers, tags of strings and closures); null is let through
      // when the TS parameter allows null (passes a null pointer, `portBind(port, null, 0)`)
      texts.push(objectArg(fe, a.pointee!, v.text, v.rep, argTypes[k - 1]?.type ?? 0));
      continue;
    }
    if (a.kind === "ConstU8Ptr") {
      // Bytes argument: pass its data pointer (BytesObject.data)
      const dp = cg.tmp();
      const d = cg.tmp();
      const bytes = objectArg(fe, "BytesObject", v.text, v.rep, 0);
      cg.line(`${dp} = getelementptr inbounds i8, ptr ${bytes}, i64 ${OFF_BYTES_DATA}`);
      cg.line(`${d} = load ptr, ptr ${dp}, align ${cg.codec.align}`);
      texts.push(d);
      continue;
    }
    const int = INT_TYPES.get(fixedInteger(a.kind, pointerWidth));
    const tsType = argTypes[k - 1]?.type ?? 0;
    if ((isPointerHandle(a.kind) || int?.ll === "i64") && v.rep === REP_VALUE && rtToken(fe, tsType)) {
      texts.push(tokenArg(fe, entry.symbol, a.kind, a.ownership === "consume_linear", v.text, tsType));
      continue;
    }
    if (int !== undefined && int.ll === "i64" && !int.signed && v.rep === REP_VALUE && fe.view.types.getType(tsType)?.tag === TY_BIGINT) {
      // Pass the full 64-bit u64 via bigint (never truncate through 53-bit f64).
      texts.push(cg.unboxBigIntLow(v.text, entry.symbol));
      continue;
    }
    if (int !== undefined && (v.rep === REP_F64 || v.rep === REP_VALUE)) {
      // Number (REP_VALUE is unboxed first); double -> integer always saturates (negative, NaN and out of range produce no poison)
      const d = v.rep === REP_VALUE ? emitTypeCheckAndUnbox(cg, fe.view.types, v.text, REP_VALUE, MTY_NUMBER, REP_F64) : v.text;
      const t = cg.tmp();
      const fn = `llvm.${int.signed ? "fptosi" : "fptoui"}.sat.${int.ll}.${cg.codec.floatSuffix}`;
      cg.line(`${t} = call ${int.ll} ${cg.unit.useExternFn(fn, int.ll, [cg.codec.numberType])}(${cg.codec.numberType} ${d})`);
      texts.push(t);
      continue;
    }
    throw fe.ice(`${entry.symbol}: argument ${a.name}: ${a.kind} is not supported in dev`);
  }
  if (k !== args.length) throw fe.ice(`${entry.symbol}: ${args.length} arguments, AbiManifestV1 takes ${k}`);
  const { ret, params } = rtSignature(entry, undefined, pointerWidth);
  const ref = cg.unit.useRt(entry.symbol);
  const call = `call ${ret} ${ref}(${params.map((p, n) => `${p} ${texts[n]!}`).join(", ")})`;
  if (ret === "void") {
    cg.line(call);
    // Standalone process exit never returns. For an embedded isolate, return
    // immediately via the normal exception ABI, bypassing JS control flow.
    if (entry.symbol === "lithrt_host_exit") cg.branchExc("true");
    return "";
  }
  const raw = cg.tmp();
  cg.line(`${raw} = ${call}`);
  if (entry.ret.convention === "status_out" || entry.ret.kind === "Status") {
    // Status ≠ 0: low-level entries do not necessarily set an exception; if none, set a JS error from the status, then take the exception exit
    const bad = cg.tmp();
    cg.line(`${bad} = icmp ne i32 ${raw}, 0`);
    cg.failIf(bad, entry.symbol, raw, REFLECT_REFUSED[entry.symbol]);
    if (outPtr === undefined) return "";
    return fromRust(fe, outPtr.type, loadOut(fe, outPtr), sig.ret, retType);
  }
  if (entry.ret.convention === "value_exc_sentinel") cg.checkedResult(raw, REP_VALUE);
  const sentinel = entry.ret.convention === "nullable_ptr" ? "null" : entry.ret.kind === "PortId" ? "0" : undefined;
  if (sentinel !== undefined) {
    const failed = cg.tmp();
    cg.line(`${failed} = icmp eq ${ret} ${raw}, ${sentinel}`);
    cg.failIf(failed, entry.symbol);
  }
  return fromRust(fe, fixedInteger(entry.ret.kind, pointerWidth), raw, sig.ret, retType);
}

/** What a reflective access refuses, and what to write instead. */
const REFLECT_REFUSED: Readonly<Record<string, string>> = {
  lithrt_reflect_set: "a key computed at run time, or one of Reflect.set, names a method, or a member that can only be written directly (`x.f = v`) or needs @reflect (lith:reflect)",
  lithrt_reflect_get: "a key computed at run time names a method, an accessor or `constructor` of a class: write the member itself (`x.constructor`), or mark it @reflect (lith:reflect)",
};

/** LLVM type of the stack slot of `out: *mut T` (a bool slot is i8); handles are `ptr`, never stored as integers. */
export function outSlotLl(t: string, word: string): string | undefined {
  if (isPointerHandle(t)) return "ptr";
  return t === "f64" ? "double" : t === "f32" ? "float" : t === "bool" ? "i8" : t === "Value" ? word : INT_TYPES.get(t)?.ll;
}

function loadOut(fe: FuncEmitter, out: { readonly p: string; readonly type: string }): string {
  const cg = fe.cg;
  const t = cg.tmp();
  if (out.type === "bool") {
    const b = cg.tmp();
    cg.line(`${b} = load i8, ptr ${out.p}, align 1`);
    cg.line(`${t} = icmp ne i8 ${b}, 0`);
    return t;
  }
  cg.line(`${t} = load ${outSlotLl(out.type, cg.codec.word)!}, ptr ${out.p}, align 8`);
  return t;
}

/** What gives back an owned handle of each type. */
const HANDLE_RELEASE: Readonly<Record<string, string>> = {
  DetachedHandle: "lithrt_detached_free", SharedBlockHandle: "lithrt_shared_release",
  IsolateRefPtr: "lithrt_isolate_reference_release", OwnedIsolateRef: "lithrt_isolate_reference_release",
};

/** Rust value -> declared TS representation (`retType` is the TS declared return type). */
function fromRust(fe: FuncEmitter, type: string, text: string, rep: number, retType: number): string {
  const cg = fe.cg;
  if (rep === REP_VOID) return "";
  if ((type === "f64" || type === "f32") && rep === REP_F64) {
    return cg.floatCast(text, type === "f32" ? "float" : "double", cg.codec.numberType);
  }
  if (type === "bool" && rep === REP_BOOL) return text;
  if (type === "Value") {
    if (rep === REP_VALUE) return text;
    // The same check as adapter entries (the single one): the full declared TS return type
    return emitTypeCheckAndUnbox(cg, fe.view.types, text, REP_VALUE, retType, rep);
  }
  if (type === "ObjectPtr") return rep === REP_REF ? text : rep === REP_VALUE ? cg.box(text, REP_REF) : bad(fe, type, rep);
  // 64-bit tokens go into 8-byte scalar boxes, not through double; handles (addresses) are stored in the box as ptr
  if (isPointerHandle(type)) {
    if (rep !== REP_VALUE || !rtToken(fe, retType)) return bad(fe, type, rep);
    // The entry handed the handle over; without a box nothing can consume it.
    return cg.boxSlot(text, "ptr", `call void ${cg.unit.useRt(HANDLE_RELEASE[type]!)}(ptr ${text})`);
  }
  const int = INT_TYPES.get(type);
  if (int !== undefined && int.ll === "i64" && rep === REP_VALUE && rtToken(fe, retType)) return cg.box(text, REP_I64);
  if (int !== undefined && int.ll === "i64" && !int.signed && rep === REP_VALUE && fe.view.types.getType(retType)?.tag === TY_BIGINT) {
    // Return the full 64-bit u64 as bigint (never truncate through 53-bit f64).
    return cg.boxBigInt(text, i64Lit(0n));
  }
  if (int !== undefined && (rep === REP_F64 || rep === REP_VALUE)) {
    const t = cg.tmp();
    cg.line(`${t} = ${int.signed ? "sitofp" : "uitofp"} ${int.ll} ${text} to ${cg.codec.numberType}`);
    return rep === REP_VALUE ? cg.box(t, REP_F64) : t;
  }
  return bad(fe, type, rep);
}

function bad(fe: FuncEmitter, type: string, rep: number): never {
  throw fe.ice(`lith:internal:runtime result ${type} as ${fe.cg.codec.llType(rep)} is not supported in dev`);
}

/** isRtTokenType, with an ICE when a token is mixed with another non-nullish type in a union. */
function rtToken(fe: FuncEmitter, t: number): boolean {
  try {
    return isRtTokenType(fe.view.types, t);
  } catch (e) {
    throw fe.ice(e instanceof Error ? e.message : String(e));
  }
}

/**
 * Token argument: checks the scalar box by the declared token type through the one guard and reads it by the target pointer or fixed 64-bit integer. Linear handles are checked non-zero first (a consumed handle throws TypeError,
 * 0 is never handed to the entry, let alone freed twice), then the slot is zeroed at the target word width: every copy of the box sees it consumed.
 */
function tokenArg(fe: FuncEmitter, symbol: string, rustType: string, linear: boolean, boxed: string, tsType: number): string {
  const cg = fe.cg;
  // A handle is an address: read the 8 bytes of the slot as ptr, not through i64 + inttoptr
  const ll = isPointerHandle(rustType) ? "ptr" : "i64";
  const zero = ll === "ptr" ? "null" : "0";
  if (admitsNullish(fe.view.types, tsType)) {
    // Nullable token: null / undefined pass 0, others are checked as an 8-byte scalar box before unboxing
    if (linear) throw fe.ice(`${symbol}: a nullable ${rustType} is not supported`);
    const [nullish, x] = [cg.tmp(), cg.tmp()];
    const start = cg.curLabel;
    const box = cg.newLabel("tok.box");
    const done = cg.newLabel("tok.done");
    cg.line(`${nullish} = ${cg.codec.nullish(cg, boxed)}`);
    cg.line(`br i1 ${nullish}, label %${done}, label %${box}`);
    cg.startLabel(box);
    emitTypeCheck(cg, fe.view.types, boxed, REP_VALUE, 0, REP_I64);
    const v = loadBoxedSlot(cg, boxed, ll);
    const end = cg.curLabel;
    cg.continueAt(done);
    cg.line(`${x} = phi ${ll} [ ${zero}, %${start} ], [ ${v}, %${end} ]`);
    return x;
  }
  emitTypeCheck(cg, fe.view.types, boxed, REP_VALUE, tsType, REP_I64);
  const x = loadBoxedSlot(cg, boxed, ll);
  if (!linear) return x;
  const live = cg.tmp();
  cg.line(`${live} = icmp ne ${ll} ${x}, ${zero}`);
  cg.guard(live, RAISE_TYPE_ERROR, `TypeError: ${symbol}: handle already consumed`);
  cg.line(`store ${cg.codec.word} 0, ptr ${boxedI64Slot(cg, boxed)}, align ${cg.codec.align}`);
  return x;
}

/** Rust object type -> run-time atom (type_id / tag), decided by `ObjectPtr<T>` of AbiManifestV1 (never guessed from TS names). */
const OBJECT_ATOMS: ReadonlyMap<string, (a: TypeAtoms) => void> = new Map([
  ["BytesObject", (a: TypeAtoms) => { a.typeIds.push(TYPE_BYTES); }],
  ["TableObject", (a: TypeAtoms) => { a.typeIds.push(TYPE_MAP, TYPE_SET, TYPE_RECORD); }],
  ["StringHeader", (a: TypeAtoms) => { a.str = true; }],
  ["ClosureObject", (a: TypeAtoms) => { a.fn = true; }],
]);

/** Object pointer argument: checks the exact kind of the boxed value by the Rust type (null let through as a null pointer when the TS parameter allows it), then takes the pointer. */
function objectArg(fe: FuncEmitter, rustType: string, text: string, rep: number, tsType: number): string {
  const cg = fe.cg;
  const atoms = emptyAtoms();
  const fill = OBJECT_ATOMS.get(rustType);
  if (fill !== undefined) fill(atoms);
  else atoms.heap = true;
  if (tsType !== 0 && admitsNullish(fe.view.types, tsType)) atoms.nul = true;
  const boxed = rep === REP_VALUE ? text : rep === REP_REF ? cg.box(text, REP_REF) : undefined;
  if (boxed === undefined) throw fe.ice(`${rustType} argument in representation ${rep}`);
  emitAtomsCheck(cg, boxed, atoms);
  return unboxTo(cg, boxed, REP_VALUE, boxed, REP_REF);
}
