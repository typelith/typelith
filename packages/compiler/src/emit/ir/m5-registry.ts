import { metadataWord } from "../hot-reload/m5-hot-entries.ts";
// Emission table of @typelith/compiler/emit registry primitives (`src/hir/intrinsics/registry-defs.ts`, front-end numbers INTR_REGISTRY_BASE + IN_*).
// Parameter / result representations are decided by mir/lowering/intrinsics.ts from the registry signature (m4-legalize-rep already converted operands): number -> double, i32 -> i32,
// i64 -> i64, f32 -> float, boolean -> i1, string / array / buffer -> ptr, unknown / bigint -> i64 Value.
// Private numeric buffers use BytesObject. Their primitive signatures supply the element width.

import { BIG_BINARY_PRIMS, BIG_COMPARE_PRIMS, INTRINSICS, SCALAR_OPS, type ScalarOp } from "../../hir/intrinsics/registry-defs.ts";
import { BIRTH_REGISTER_ZCT, REP_F64, REP_I64, REP_REF } from "../../mir/ir/ops.ts";
import { intrinsicInfo, isIndexParam } from "../../mir/lowering/intrinsics.ts";
import {
  BIGINT_OP_ADD, BIGINT_OP_DIV, BIGINT_OP_NEG, BIGINT_OP_NOT, BIGINT_OP_POW, BIGINT_OP_REM, CANONICAL_NAN, STATUS_INVALID_ARGUMENT,
  DOUBLE_OFFSET, LL_TYPE_INFO, TYPE_ID_MASK, TYPE_RECORD, TYPE_FLAG_ANONYMOUS, TYPE_STD_BRAND_SHIFT, TYPE_STD_BRAND_MASK,
  OFF_ARRAY_LENGTH, OFF_BYTES_DATA,
  TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY,
  ASCII_STRING_BYTES_FIELD, LL_ASCII_STRING, TYPE_ASCII_STRING, HF_SHARED_ASCII, LL_UTF16_STRING, UTF16_STRING_UNITS_FIELD, TYPE_INFO_FLAGS_FIELD,
  BYTES_DETACHED, BYTES_OBJECT_SOURCE_FIELD,
} from "./m5-abi.gen.ts";
import { i64Lit, TBAA_BYTES, TBAA_ELEMS, TBAA_SLOT, type CodeGen } from "../functions/m5-codegen.ts";
import type { FuncEmitter } from "../functions/m5-function.ts";
import { CG_ARRAY_ALLOC, CG_ARRAY_FILL, CG_ARRAY_LENGTH_ERROR, CG_ARRAY_PUSH, CG_CHAR_CODE_AT, TYPE_COUNT, TYPE_INFOS } from "./m5-mangle.ts";
import { RAISE_RANGE_ERROR, RAISE_TYPE_ERROR, sharedLoadFn, sharedStoreFn } from "./m5-support.ts";
import { atomsPredicate, emitStringHash, emptyAtoms } from "../functions/m5-type-check.ts";
import { emitFfiCall, emitFfiCallback, emitFfiCallPointer } from "../runtime/m5-ffi.ts";

type Emit = (fe: FuncEmitter, i: number, a: readonly string[], res: string) => void;


// ---- Helpers ----

function llvmFn(cg: CodeGen, name: string, ret: string, params: readonly string[]): string {
  return cg.unit.useExternFn(name, ret, params);
}

/** A non-negative integer (by contract) double -> i32. */
function u32(cg: CodeGen, d: string): string {
  return cg.assign(`call i32 ${llvmFn(cg, "llvm.fptoui.sat.i32.f64", "i32", ["double"])}(double ${d})`);
}

/** A double (by contract) -> i64 index. */
function idx64(cg: CodeGen, d: string): string {
  return cg.assign(`call i64 ${llvmFn(cg, "llvm.fptoui.sat.i64.f64", "i64", ["double"])}(double ${d})`);
}

/** The result register is an existing value (LLVM has no copy instruction). */
function copy(cg: CodeGen, res: string, ty: string, v: string): void {
  cg.line(`${res} = select i1 true, ${ty} ${v}, ${ty} ${v}`);
}

function statusGuard(cg: CodeGen, st: string, kind: number, what: string): void {
  const ok = cg.assign(`icmp eq i32 ${st}, 0`);
  cg.guard(ok, kind, `${kind === RAISE_TYPE_ERROR ? "TypeError" : "RangeError"}: ${what}`);
}

export function byteLength(cg: CodeGen, storage: string): string {
  const field = cg.assign(`getelementptr inbounds i8, ptr ${storage}, i64 ${cg.codec.layout.OFF_BYTES_LENGTH}`);
  const n = cg.assign(`load ${cg.codec.word}, ptr ${field}, align ${cg.codec.align}, ${TBAA_SLOT}`);
  if (!cg.codec.narrow) return n;
  return cg.assign(`zext i32 ${n} to i64`);
}

// The string runtime takes lengths and capacities in 32-bit code units.
function stringCapacity(cg: CodeGen, storage: string, ty: string): string {
  let count = byteLength(cg, storage);
  if (ty === "i16") {
    const units = cg.assign(`lshr i64 ${count}, 1`);
    count = units;
  }
  return cg.assign(`trunc i64 ${count} to i32`);
}

function canonNaN(cg: CodeGen, d: string): string {
  const nan = cg.assign(`fcmp uno double ${d}, 0.0`);
  return cg.assign(`select i1 ${nan}, double 0x${CANONICAL_NAN.toString(16).toUpperCase()}, double ${d}`);
}

// ---- Scalar instructions -> LLVM ----

/** One MACHINE primitive. The result goes into res (unused when there is none). */
export function emitMachine(cg: CodeGen, op: ScalarOp, args: readonly string[], res: string): void {
  const [a, b] = args;
  const T = ["", "i32", "i64", "float", cg.codec.numberType][op.params[0]!]!;
  function binary(instruction: string): void {
    cg.line(`${res} = ${instruction} ${T} ${a}, ${b}`);
  }
  const kind = op.operation;
  switch (kind) {
    case "clz": case "ctz": {
      const fn = llvmFn(cg, (kind === "clz" ? "llvm.ctlz." : "llvm.cttz.") + T, T, [T, "i1"]);
      cg.line(`${res} = call ${T} ${fn}(${T} ${a}, i1 false)`);
      return;
    }
    case "popcnt": case "bswap": {
      const fn = llvmFn(cg, (kind === "popcnt" ? "llvm.ctpop." : "llvm.bswap.") + T, T, [T]);
      cg.line(`${res} = call ${T} ${fn}(${T} ${a})`);
      return;
    }
    case "i32.bswap16": {
      const lo = cg.assign(`trunc i32 ${a} to i16`);
      const swapped = cg.assign(`call i16 ${llvmFn(cg, "llvm.bswap.i16", "i16", ["i16"])}(i16 ${lo})`);
      cg.line(`${res} = zext i16 ${swapped} to i32`);
      return;
    }
    case "f32.sin": case "f32.cos": {
      const fn = llvmFn(cg, kind === "f32.sin" ? "llvm.sin.f32" : "llvm.cos.f32", "float", ["float"]);
      cg.line(`${res} = call float ${fn}(float ${a})`);
      return;
    }
    case "f32.round": {
      // Ties go towards +∞. Choosing ceil on the upper half also preserves -0.
      const lo = cg.assign(`call float ${llvmFn(cg, "llvm.floor.f32", "float", ["float"])}(float ${a})`);
      const hi = cg.assign(`call float ${llvmFn(cg, "llvm.ceil.f32", "float", ["float"])}(float ${a})`);
      const fraction = cg.assign(`fsub float ${a}, ${lo}`);
      const up = cg.assign(`fcmp oge float ${fraction}, 0.5`);
      cg.line(`${res} = select i1 ${up}, float ${hi}, float ${lo}`);
      return;
    }
    case "fdiv": cg.line(`${res} = fdiv float ${a}, ${cg.fdivDivisor("float", b!)}`); return;
    case "fadd": case "fsub": case "fmul":
    case "add": case "mul": case "sub": case "and": case "or": case "xor": binary(kind); return;
    case "divS": case "divU": case "remS": case "remU": {
      const nonzero = cg.assign(`icmp ne ${T} ${b}, 0`);
      cg.guard(nonzero, RAISE_RANGE_ERROR, "RangeError: integer divide by zero");
      if (kind === "divU" || kind === "remU") { binary(kind === "divU" ? "udiv" : "urem"); return; }
      // LLVM also makes MIN % -1 poison. Use a safe divisor for that exact pair.
      const min = cg.assign(`icmp eq ${T} ${a}, ${T === "i32" ? "-2147483648" : "-9223372036854775808"}`);
      const neg = cg.assign(`icmp eq ${T} ${b}, -1`);
      const overflow = cg.assign(`and i1 ${min}, ${neg}`);
      if (kind === "remS") {
        const divisor = cg.assign(`select i1 ${overflow}, ${T} 1, ${T} ${b}`);
        cg.line(`${res} = srem ${T} ${a}, ${divisor}`);
      } else {
        const ok = cg.assign(`xor i1 ${overflow}, true`);
        cg.guard(ok, RAISE_RANGE_ERROR, "RangeError: integer overflow");
        binary("sdiv");
      }
      return;
    }
    case "eq": case "ltS": case "ltU": case "leS": case "leU": {
      const cmp = cg.tmp();
      const pred = kind === "eq" ? "eq" : kind === "ltS" ? "slt" : kind === "ltU" ? "ult" : kind === "leS" ? "sle" : "ule";
      cg.line(`${cmp} = icmp ${pred} ${T} ${a}, ${b}`);
      cg.line(`${res} = zext i1 ${cmp} to i32`);
      return;
    }
    case "shl": case "shrS": case "shrU": {
      const shift = cg.assign(`and ${T} ${b}, ${T === "i32" ? 31 : 63}`);
      cg.line(`${res} = ${kind === "shl" ? "shl" : kind === "shrS" ? "ashr" : "lshr"} ${T} ${a}, ${shift}`);
      return;
    }
    case "i64.fromI32S": cg.line(`${res} = sext i32 ${a} to i64`); return;
    case "f32.toBits": cg.line(`${res} = bitcast float ${a} to i32`); return;
    case "f32.fromBits": cg.line(`${res} = bitcast i32 ${a} to float`); return;
    case "i64.wrapToI32": cg.line(`${res} = trunc i64 ${a} to i32`); return;
    case "i64.fromI32U": cg.line(`${res} = zext i32 ${a} to i64`); return;
    case "f32.fromF64": case "f32.toF64": {
      if (cg.codec.narrow) copy(cg, res, "float", a!);
      else if (kind === "f32.fromF64") cg.line(`${res} = fptrunc double ${a} to float`);
      else cg.line(`${res} = fpext float ${a} to double`);
      return;
    }
    case "f64.fromI32S": cg.line(`${res} = sitofp i32 ${a} to ${cg.codec.numberType}`); return;
    case "f64.fromI32U": cg.line(`${res} = uitofp i32 ${a} to ${cg.codec.numberType}`); return;
    case "f64.toBits": cg.line(`${res} = bitcast double ${cg.floatCast(a!, T, "double")} to i64`); return;
    case "f64.fromBits": {
      const raw = cg.codec.narrow ? cg.tmp() : res;
      cg.line(`${raw} = bitcast i64 ${a} to double`);
      if (cg.codec.narrow) cg.line(`${res} = fptrunc double ${raw} to float`);
      return;
    }
    case "f64.satToI32S": case "f64.satToI32U": {
      const fn = (kind === "f64.satToI32S" ? "llvm.fptosi.sat.i32." : "llvm.fptoui.sat.i32.") + cg.codec.floatSuffix;
      cg.line(`${res} = call i32 ${llvmFn(cg, fn, "i32", [T])}(${T} ${a})`);
      return;
    }
    case "abs": case "ceil": case "floor": case "trunc": case "nearest": case "roundEven": case "sqrt":
    case "min": case "max": case "copysign": {
      const stem = kind === "abs" ? "fabs" : kind === "nearest" || kind === "roundEven" ? "roundeven"
        : kind === "min" ? "minimum" : kind === "max" ? "maximum" : kind;
      const fn = llvmFn(cg, "llvm." + stem + (T === "float" ? ".f32" : ".f64"), T, op.params.map(() => T));
      cg.line(`${res} = call ${T} ${fn}(${args.map(x => T + " " + x).join(", ")})`);
      return;
    }
    default: throw new Error(`no LLVM emitter for ${kind}`);
  }
}

// ---- Standard library primitives ----

function rt(fe: FuncEmitter, name: string): string {
  return fe.cg.unit.useRt(name);
}

/** Start address and length (i32) of buffer [start, end) (double). */
function bufRange(cg: CodeGen, b: string, start: string, end: string, ty: string): { readonly p: string; readonly n: string } {
  const s = u32(cg, start);
  const e = u32(cg, end);
  // s <= e <= length before the subtraction and GEP (an unsigned subtraction wrapping would get past the runtime's length check)
  const o1 = cg.assign(`icmp ule i32 ${s}, ${e}`);
  const o2 = cg.assign(`icmp ule i32 ${e}, ${stringCapacity(cg, b, ty)}`);
  const ok = cg.assign(`and i1 ${o1}, ${o2}`);
  cg.guard(ok, RAISE_RANGE_ERROR, "RangeError: buffer range out of bounds");
  const n = cg.assign(`sub i32 ${e}, ${s}`);
  const z = cg.assign(`zext i32 ${s} to i64`);
  const p = cg.assign(`getelementptr inbounds ${ty}, ptr ${bytePointer(cg, b, "0")}, i64 ${z}`);
  return { p, n };
}

/** str.copyUnits / copyAscii / tryCopyAscii: dst[di ..) = code units [si, si+n) of s. */
function strCopy(ty: string, fn: string, tryOnly: boolean): Emit {
  return (fe, _i, [dst, di, s, si, n], res) => {
    const cg = fe.cg;
    const at = u32(cg, di!);
    const len = stringCapacity(cg, dst!, ty);
    atMostLength(cg, at, len);
    const cap = cg.assign(`sub i32 ${len}, ${at}`);
    const z = cg.assign(`zext i32 ${at} to i64`);
    const p = cg.assign(`getelementptr inbounds ${ty}, ptr ${bytePointer(cg, dst!, "0")}, i64 ${z}`);
    const st = cg.assign(`call i32 ${rt(fe, fn)}(ptr ${cg.heap()}, ptr ${s!}, i32 ${u32(cg, si!)}, i32 ${u32(cg, n!)}, ptr ${p}, i32 ${cap})`);
    if (tryOnly) cg.line(`${res} = icmp eq i32 ${st}, 0`);
    else statusGuard(cg, st, RAISE_RANGE_ERROR, "string copy out of range");
  };
}

/** str.writeAscii / str.writeUnits: the destination is the str.alloc* string itself (code units after the header), bounds as strCopy. */
function strWrite(layout: string, field: number, fn: string): Emit {
  return (fe, _i, [dst, di, s, si, n], _res) => {
    const cg = fe.cg;
    const at = u32(cg, di!);
    const [cap, z, p, st] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
    const len = cg.stringLength(dst!);
    atMostLength(cg, at, len);
    cg.line(`${cap} = sub i32 ${len}, ${at}`);
    cg.line(`${z} = zext i32 ${at} to i64`);
    cg.line(`${p} = getelementptr inbounds ${layout}, ptr ${dst!}, i32 0, i32 ${field}, i64 ${z}`);
    // Heap* is null: the copy does not flatten a UTF-8 source (source_repr allocates nothing), so there is no collection point before the destination is full
    cg.line(`${st} = call i32 ${rt(fe, fn)}(ptr null, ptr ${s!}, i32 ${u32(cg, si!)}, i32 ${u32(cg, n!)}, ptr ${p}, i32 ${cap})`);
    statusGuard(cg, st, RAISE_RANGE_ERROR, "string copy out of range");
  };
}

/** The write start does not exceed the length (`at <= len`), then compute the remaining capacity. */
function atMostLength(cg: CodeGen, at: string, len: string): void {
  const ok = cg.assign(`icmp ule i32 ${at}, ${len}`);
  cg.guard(ok, RAISE_RANGE_ERROR, "RangeError: buffer offset out of bounds");
}

function nonNull(cg: CodeGen, p: string, what: string): void {
  const ok = cg.assign(`icmp ne ptr ${p}, null`);
  cg.guard(ok, RAISE_RANGE_ERROR, `RangeError: ${what}`);
}

/** bigint (boxed Value) -> register pair lo / hi (lithrt_bigint_reg). */
function bigReg(fe: FuncEmitter, v: string): { readonly lo: string; readonly hi: string } {
  return readBigReg(fe.cg, fe.cg.unboxBigInt(v));
}

function readBigReg(cg: CodeGen, out: string): { readonly lo: string; readonly hi: string } {
  const lo = cg.assign(`load i64, ptr ${out}, align 8`);
  const hp = cg.assign(`getelementptr inbounds i64, ptr ${out}, i64 1`);
  const hi = cg.assign(`load i64, ptr ${hp}, align 8`);
  return { lo, hi };
}

/**
 * Materialize an owned result only after the runtime wrote both register words. `invalid`: the RangeError message for
 * STATUS_INVALID_ARGUMENT when the entry gives it a meaning of its own (a zero divisor, a negative exponent); any other
 * failure is `what`.
 */
function emitBigResult(fe: FuncEmitter, fn: string, args: string, res: string, parse = false, what = "invalid or unrepresentable BigInt", invalid?: string): void {
  const cg = fe.cg;
  const out = cg.tmp();
  cg.prologue.push(`  ${out} = alloca [2 x i64], align 8`);
  const status = cg.assign(`call i32 ${rt(fe, fn)}(ptr ${cg.heap()}, ${args}, ptr ${out})`);
  const origin = cg.curLabel;
  const done = cg.newLabel("big.done");
  if (parse) {
    const invalid = cg.tmp();
    const next = cg.newLabel("big.parse");
    cg.line(`${invalid} = icmp eq i32 ${status}, ${STATUS_INVALID_ARGUMENT}`);
    cg.line(`br i1 ${invalid}, label %${done}, label %${next}`);
    cg.startLabel(next);
  }
  if (invalid !== undefined) {
    const valid = cg.assign(`icmp ne i32 ${status}, ${STATUS_INVALID_ARGUMENT}`);
    cg.guard(valid, RAISE_RANGE_ERROR, `RangeError: ${invalid}`);
  }
  statusGuard(cg, status, RAISE_RANGE_ERROR, what);
  const { lo, hi } = readBigReg(cg, out);
  const value = cg.boxBigInt(lo, hi);
  if (parse) {
    const parsed = cg.curLabel;
    cg.continueAt(done);
    cg.line(`${res} = phi ${cg.codec.word} [ ${cg.codec.undef}, %${origin} ], [ ${value}, %${parsed} ]`);
  } else copy(cg, res, cg.codec.word, value);
}

// BytesSource is repr(C, u32) (lith-abi/src/types.rs): Detached = 3 (BYTES_DETACHED), Shared = 4.
// Only the Shared variant guarantees a 64-byte-aligned base. TypedArray offsets are multiples
// of the element width; DataView offsets are arbitrary (sharedWide). Private external buffers may have arbitrary alignment.
export const BYTES_SHARED = BYTES_DETACHED + 1;

export function sourceTag(cg: CodeGen, storage: string): string {
  const field = cg.assign(`getelementptr inbounds ${cg.codec.layout.LL_BYTES_OBJECT}, ptr ${storage}, i32 0, i32 ${BYTES_OBJECT_SOURCE_FIELD}`);
  const tag = cg.assign(`load i32, ptr ${field}, align 4, ${TBAA_SLOT}`);
  return tag;
}

function isSharedStorage(cg: CodeGen, storage: string): string {
  return cg.assign(`icmp eq i32 ${sourceTag(cg, storage)}, ${BYTES_SHARED}`);
}

function byteAccess(cg: CodeGen, storage: string, emit: (shared: boolean) => void, { result, ty, source }: { result?: string; ty?: string; source?: string } = {}): void {
  let shared = isSharedStorage(cg, storage);
  if (source) {
    const either = cg.assign(`or i1 ${shared}, ${isSharedStorage(cg, source)}`);
    shared = either;
  }
  const [local, atomic, done] = [cg.newLabel("local"), cg.newLabel("shared"), cg.newLabel("bytesDone")];
  cg.line(`br i1 ${shared}, label %${atomic}, label %${local}`);
  cg.startLabel(local);
  emit(false);
  cg.line(`br label %${done}`);
  cg.startLabel(atomic);
  emit(true);
  const from = cg.curLabel; // a wide access may have split the block
  cg.continueAt(done);
  if (result) cg.line(`${result} = phi ${ty} [ ${result}.local, %${local} ], [ ${result}.shared, %${from} ]`);
}

// One wide access of shared memory. A wide atomic needs a naturally aligned address: a typed array's always is, a DataView's may be
// anything (ByteElem.any), and LLVM takes `align` as a fact. The address decides here; an unaligned one goes byte by byte, each byte atomic
// (JS allows such an access to tear, not to race).
function sharedWide(cg: CodeGen, p: string, bits: number, wide: () => void, split: () => void): void {
  const low = cg.assign(`and i32 ${cg.assign(`ptrtoint ptr ${p} to i32`)}, ${bits / 8 - 1}`);
  const [aligned, unaligned, done] = [cg.newLabel("aligned"), cg.newLabel("unaligned"), cg.newLabel("wideDone")];
  cg.line(`br i1 ${cg.assign(`icmp eq i32 ${low}, 0`)}, label %${aligned}, label %${unaligned}`);
  cg.startLabel(aligned);
  wide();
  cg.line(`br label %${done}`);
  cg.startLabel(unaligned);
  split();
  cg.continueAt(done);
}

function atomicLoad(cg: CodeGen, res: string, ty: string, bits: number, p: string): void {
  cg.line(`${res} = load atomic ${ty}, ptr ${p} unordered, align ${bits / 8}, ${TBAA_BYTES}`);
}

function atomicStore(cg: CodeGen, value: string, ty: string, bits: number, p: string): void {
  cg.line(`store atomic ${ty} ${value}, ptr ${p} unordered, align ${bits / 8}, ${TBAA_BYTES}`);
}

function sharedLoad(cg: CodeGen, res: string, ty: string, bits: number, p: string): void {
  const whole = cg.tmp(), parts = cg.tmp();
  let from = "", other = "";
  sharedWide(cg, p, bits, () => { atomicLoad(cg, whole, ty, bits, p); from = cg.curLabel; }, () => {
    const raw = cg.assign(`call i64 ${sharedLoadFn(cg.unit)}(ptr ${p}, i64 ${bits / 8})`);
    const int = bits === 64 ? raw : cg.assign(`trunc i64 ${raw} to i${bits}`);
    cg.line(`${parts} = bitcast i${bits} ${int} to ${ty}`);
    other = cg.curLabel;
  });
  cg.line(`${res} = phi ${ty} [ ${whole}, %${from} ], [ ${parts}, %${other} ]`);
}

function sharedStore(cg: CodeGen, value: string, ty: string, bits: number, p: string): void {
  sharedWide(cg, p, bits, () => { atomicStore(cg, value, ty, bits, p); }, () => {
    const int = cg.assign(`bitcast ${ty} ${value} to i${bits}`);
    const raw = bits === 64 ? int : cg.assign(`zext i${bits} ${int} to i64`);
    cg.line(`call void ${sharedStoreFn(cg.unit)}(ptr ${p}, i64 ${bits / 8}, i64 ${raw})`);
  });
}

// Compare addresses, not wrapper identity: two SAB shells can alias one block.
function atomicBytes(cg: CodeGen, p: string, length: string, input: { byte: string } | { source: string }): void {
  const source = "source" in input ? input.source : undefined;
  const backwards = cg.tmp(), last = cg.tmp();
  if (source) {
    cg.line(`${backwards} = icmp ugt ptr ${p}, ${source}`);
    cg.line(`${last} = sub i64 ${length}, 1`);
  }
  const [start, test, body, end] = [cg.curLabel, cg.newLabel("fill"), cg.newLabel("write"), cg.newLabel("filled")];
  const [i, more, at, next] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
  cg.continueAt(test);
  cg.line(`${i} = phi i64 [ 0, %${start} ], [ ${next}, %${body} ]`);
  cg.line(`${more} = icmp ult i64 ${i}, ${length}`);
  cg.enterIf(more, body, end);
  let index = i;
  let byte: string;
  if ("source" in input) {
    const reverse = cg.tmp(), from = cg.tmp();
    index = cg.tmp();
    byte = cg.tmp();
    cg.line(`${reverse} = sub i64 ${last}, ${i}`);
    cg.line(`${index} = select i1 ${backwards}, i64 ${reverse}, i64 ${i}`);
    cg.line(`${from} = getelementptr inbounds i8, ptr ${source}, i64 ${index}`);
    cg.line(`${byte} = load atomic i8, ptr ${from} unordered, align 1, ${TBAA_BYTES}`);
  } else byte = input.byte;
  cg.line(`${at} = getelementptr inbounds i8, ptr ${p}, i64 ${index}`);
  cg.line(`store atomic i8 ${byte}, ptr ${at} unordered, align 1, ${TBAA_BYTES}`);
  cg.line(`${next} = add i64 ${i}, 1`);
  cg.line(`br label %${test}`);
  cg.startLabel(end);
}

export function bytePointer(cg: CodeGen, storage: string, offset: string): string {
  const field = cg.tmp();
  const data = cg.tmp();
  const at = cg.tmp();
  cg.line(`${field} = getelementptr inbounds i8, ptr ${storage}, i64 ${OFF_BYTES_DATA}`);
  // the storage's own fields are object memory (TBAA_SLOT): element stores (TBAA_BYTES) never overwrite them
  cg.line(`${data} = load ptr, ptr ${field}, align ${cg.codec.align}, ${TBAA_SLOT}`);
  cg.line(`${at} = getelementptr inbounds i8, ptr ${data}, i64 ${offset}`);
  return at;
}

function buildTable(): ReadonlyMap<string, Emit> {
  const t = new Map<string, Emit>();
  const heap = (fe: FuncEmitter): string => fe.cg.heap();

  // ---- Static C calls and callback slots of lith:ffi (emit/runtime/m5-ffi.ts) ----
  t.set("ffi.call", emitFfiCall);
  t.set("ffi.callback", emitFfiCallback);
  t.set("ffi.callPointer", emitFfiCallPointer);

  // ---- Strings ----
  t.set("str.codeUnits", (fe, _i, codes, res) => {
    const cg = fe.cg;
    const data = cg.tmp();
    cg.prologue.push(`  ${data} = alloca [${codes.length} x i16], align 2`);
    codes.forEach((code, k) => {
      const unit = cg.assign(`trunc i32 ${cg.toInt32(code, "double")} to i16`);
      const slot = cg.assign(`getelementptr inbounds i16, ptr ${data}, i64 ${k}`);
      cg.line(`store i16 ${unit}, ptr ${slot}, align 2`);
    });
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_from_utf16")}(ptr ${heap(fe)}, ptr ${data}, i32 ${codes.length}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "invalid code unit range");
  });
  t.set("str.fromCodes", (fe, _i, [codes, s, e], res) => {
    const cg = fe.cg;
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_from_codes")}(ptr ${heap(fe)}, ptr ${codes!}, i32 ${u32(cg, s!)}, i32 ${u32(cg, e!)}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "invalid code unit range");
  });
  t.set("str.concat", (fe, _i, [x, y], res) => {
    fe.cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_concat")}(ptr ${heap(fe)}, ptr ${x!}, ptr ${y!}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(fe.cg, res, "Invalid string length");
  });
  t.set("str.slice", (fe, _i, [s, a, b], res) => {
    const cg = fe.cg;
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_slice")}(ptr ${heap(fe)}, ptr ${s!}, i32 ${u32(cg, a!)}, i32 ${u32(cg, b!)}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "string slice out of range");
  });
  t.set("str.equals", (fe, _i, [x, y], res) => fe.cg.line(`${res} = call zeroext i1 ${rt(fe, "lithrt_string_equals")}(ptr ${heap(fe)}, ptr ${x!}, ptr ${y!})`));
  t.set("str.copyUnits", strCopy("i16", "lithrt_string_copy_units", false));
  t.set("str.copyAscii", strCopy("i8", "lithrt_string_copy_ascii", false));
  t.set("str.tryCopyAscii", strCopy("i8", "lithrt_string_copy_ascii", true));
  t.set("str.writeAscii", strWrite(LL_ASCII_STRING, ASCII_STRING_BYTES_FIELD, "lithrt_string_copy_ascii"));
  t.set("str.writeUnits", strWrite(LL_UTF16_STRING, UTF16_STRING_UNITS_FIELD, "lithrt_string_copy_units"));
  for (const [name, fn] of [["str.allocAscii", "lithrt_string_alloc_ascii"], ["str.allocUnits", "lithrt_string_alloc_units"]] as const) {
    t.set(name, (fe, _i, [n], res) => {
      // Bound-check the length before converting (u32 saturates: above 2^32 - 1 it would become a 4 GiB allocation)
      const fits = fe.cg.assign(`fcmp ole double ${n!}, 4294967295.0`);
      fe.cg.guard(fits, RAISE_RANGE_ERROR, "RangeError: Invalid string length");
      fe.cg.line(`${res} = call ptr ${rt(fe, fn)}(ptr ${heap(fe)}, i32 ${u32(fe.cg, n!)}, i32 ${BIRTH_REGISTER_ZCT})`);
      nonNull(fe.cg, res, "invalid string length");
    });
  }
  t.set("str.fromCodeUnits", (fe, _i, [b, s, e], res) => {
    const end = fe.cg.assign(`fadd double ${s}, ${e}`);
    const r = bufRange(fe.cg, b!, s!, end, "i16");
    fe.cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_from_utf16")}(ptr ${heap(fe)}, ptr ${r.p}, i32 ${r.n}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(fe.cg, res, "invalid string range");
  });
  t.set("str.fromAscii", (fe, _i, [b, s, e], res) => {
    const r = bufRange(fe.cg, b!, s!, e!, "i8");
    fe.cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_from_ascii")}(ptr ${heap(fe)}, ptr ${r.p}, i32 ${r.n}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(fe.cg, res, "invalid string range");
  });
  t.set("str.isAscii", (fe, _i, [s], res) => fe.cg.line(`${res} = call zeroext i1 ${rt(fe, "lithrt_string_is_ascii")}(ptr ${heap(fe)}, ptr ${s!})`));
  t.set("str.compare", (fe, _i, [x, y], res) => {
    const cg = fe.cg;
    const c = cg.assign(`call i32 ${rt(fe, "lithrt_string_compare")}(ptr ${heap(fe)}, ptr ${x!}, ptr ${y!})`);
    const lt = cg.assign(`icmp slt i32 ${c}, 0`);
    const gt = cg.assign(`icmp sgt i32 ${c}, 0`);
    const s1 = cg.assign(`select i1 ${gt}, double 1.0, double 0.0`);
    cg.line(`${res} = select i1 ${lt}, double -1.0, double ${s1}`);
  });
  t.set("str.indexOf", (fe, _i, [s, n, from], res) => {
    // Registry convention: from past the length gives -1 (the empty string too); lithrt_string_index_of is String.prototype.indexOf, which clamps from to the length
    const cg = fe.cg;
    const [f, len, past, k, r] = [u32(cg, from!), cg.stringLength(s!), cg.tmp(), cg.tmp(), cg.tmp()];
    cg.line(`${past} = icmp ugt i32 ${f}, ${len}`);
    cg.line(`${k} = call i32 ${rt(fe, "lithrt_string_index_of")}(ptr ${heap(fe)}, ptr ${s!}, ptr ${n!}, i32 ${f})`);
    cg.line(`${r} = select i1 ${past}, i32 -1, i32 ${k}`);
    cg.line(`${res} = sitofp i32 ${r} to double`);
  });
  t.set("str.numberAscii", (fe, _i, [b, at, x], res) => {
    const cg = fe.cg;
    const k = u32(cg, at!);
    const len = stringCapacity(cg, b!, "i8");
    atMostLength(cg, k, len);
    const [cap, cap64, z, p, n, end] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
    cg.line(`${cap} = sub i32 ${len}, ${k}`);
    if (!cg.codec.narrow) cg.line(`${cap64} = zext i32 ${cap} to i64`);
    cg.line(`${z} = zext i32 ${k} to i64`);
    cg.line(`${p} = getelementptr inbounds i8, ptr ${bytePointer(cg, b!, "0")}, i64 ${z}`);
    cg.line(`${n} = call ${cg.codec.word} ${rt(fe, "lithrt_number_ascii")}(double ${x!}, ptr ${p}, ${cg.codec.word} ${cg.codec.narrow ? cap : cap64})`);
    cg.line(`${end} = add ${cg.codec.word} ${cg.codec.narrow ? k : z}, ${n}`);
    cg.line(`${res} = uitofp ${cg.codec.word} ${end} to double`);
  });
  // ---- Arrays ----
  t.set("arr.push", (fe, _i, [a, v], _res) => arrPush(fe.cg, a!, v!));
  t.set("arr.setLen", (fe, _i, [a, n], _res) => {
    const cg = fe.cg;
    const st = cg.assign(`call i32 ${rt(fe, "lithrt_array_set_length")}(ptr ${heap(fe)}, ptr ${a!}, i32 ${u32(cg, n!)})`);
    const ok = cg.assign(`icmp eq i32 ${st}, 0`);
    const pass = cg.newLabel("chk"), fail = cg.newLabel("err");
    cg.line(`br i1 ${ok}, label %${pass}, label %${fail}`);
    cg.startLabel(fail);
    cg.line(`call void ${cg.unit.useExternFn(CG_ARRAY_LENGTH_ERROR, "void", ["ptr", "i32"])}(ptr %iso, i32 ${st})`);
    cg.gotoExc();
    cg.startLabel(pass);
  });
  t.set("arr.alloc", (fe, _i, [n], res) => {
    const alloc = fe.cg.unit.useExternFn(CG_ARRAY_ALLOC, "ptr", ["ptr", "i32", "i32"]);
    fe.cg.line(`${res} = call ptr ${alloc}(ptr ${heap(fe)}, i32 ${TYPE_VALUE_ARRAY}, i32 ${u32(fe.cg, n!)})`);
    nonNull(fe.cg, res, "invalid array length");
  });
  t.set("arr.copy", (fe, _i, [d, di, s, si, n], _res) => {
    const cg = fe.cg;
    const st = cg.assign(`call i32 ${rt(fe, "lithrt_array_copy")}(ptr ${heap(fe)}, ptr ${d!}, i32 ${u32(cg, di!)}, ptr ${s!}, i32 ${u32(cg, si!)}, i32 ${u32(cg, n!)})`);
    statusGuard(cg, st, RAISE_TYPE_ERROR, "value does not match the array's element type");
  });
  t.set("arr.fill", (fe, _i, [a, v, s, e], _res) => {
    const cg = fe.cg;
    const st = cg.assign(`call i32 ${cg.unit.useExternFn(CG_ARRAY_FILL, "i32", ["ptr", "ptr", cg.codec.word, "i32", "i32"])}(ptr %iso, ptr ${a!}, ${cg.codec.word} ${v!}, i32 ${u32(cg, s!)}, i32 ${u32(cg, e!)})`);
    cg.checkStatus(st);
  });
  // The copy keeps the source's storage kind (number[] stays f64 storage): writing a non-number later widens it in place at run time
  t.set("arr.copyOf", (fe, _i, [a, from, n], res) => {
    const cg = fe.cg;
    const [f, k, end] = [u32(cg, from!), u32(cg, n!), cg.tmp()];
    cg.line(`${end} = add i32 ${f}, ${k}`);
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_array_copy_of")}(ptr ${heap(fe)}, ptr ${a!}, i32 ${f}, i32 ${end}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "array copy out of range");
  });

  // ---- Numbers ----
  const hiLo = (hi: boolean): Emit => (fe, _i, [x], res) => {
    const cg = fe.cg;
    const [bits, w] = [cg.tmp(), cg.tmp()];
    cg.line(`${bits} = bitcast double ${x!} to i64`);
    if (hi) {
      const s = cg.assign(`lshr i64 ${bits}, 32`);
      cg.line(`${w} = trunc i64 ${s} to i32`);
    } else cg.line(`${w} = trunc i64 ${bits} to i32`);
    cg.line(`${res} = uitofp i32 ${w} to double`);
  };
  t.set("f64.hiBits", hiLo(true));
  t.set("f64.loBits", hiLo(false));
  t.set("f64.fromHiLo", (fe, _i, [hi, lo], res) => {
    const cg = fe.cg;
    const [h32, l32] = [u32(cg, hi!), u32(cg, lo!)];
    const h = cg.assign(`zext i32 ${h32} to i64`);
    const l = cg.assign(`zext i32 ${l32} to i64`);
    const hs = cg.assign(`shl i64 ${h}, 32`);
    const bits = cg.assign(`or i64 ${hs}, ${l}`);
    const d = cg.assign(`bitcast i64 ${bits} to double`);
    copy(cg, res, "double", canonNaN(cg, d));
  });
  t.set("f64.toInt32", (fe, _i, [x], res) => fe.cg.line(`${res} = sitofp i32 ${fe.cg.toInt32(x!, "double")} to double`));
  t.set("f64.toUint32", (fe, _i, [x], res) => fe.cg.line(`${res} = uitofp i32 ${fe.cg.toInt32(x!, "double")} to double`));

  // ---- Type tests, metadata ----
  t.set("is.bigint", (fe, _i, [x], res) => fe.cg.line(`${res} = call zeroext i1 ${rt(fe, "lithrt_value_is_bigint")}(${fe.cg.codec.word} ${x!})`));
  const metadata = (plain: boolean): Emit => (fe, _i, [x], res) => {
    const cg = fe.cg;
    const start = cg.curLabel;
    const read = cg.newLabel("brand.read");
    const done = cg.newLabel("brand.done");
    const heap = cg.codec.isHeap(cg, x!);
    cg.enterIf(heap, read, done);
    const p = cg.assign(`inttoptr ${cg.codec.word} ${x} to ptr`);
    const tid = cg.typeId(p);
    const count = cg.assign(`load i32, ptr ${cg.unit.useExternData(TYPE_COUNT, "i32")}, align 4`);
    const valid = cg.assign(`icmp ult i32 ${tid}, ${count}`);
    const infos = cg.unit.useExternData(TYPE_INFOS, `[0 x ${LL_TYPE_INFO}]`);
    const [field, raw, masked, result] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
    const load = (id: string) => {
      cg.line(`${field} = getelementptr inbounds [0 x ${LL_TYPE_INFO}], ptr ${infos}, i64 0, i32 ${id}, i32 ${TYPE_INFO_FLAGS_FIELD}`);
      cg.line(`${raw} = load i32, ptr ${field}, align 4`);
      return raw;
    };
    // Only epoch 0 lives in the image. In dev, consult the heap for registered patch rows.
    if (!cg.unit.dev) {
      const base = cg.newLabel("brand.base");
      cg.enterIf(valid, base, done);
    }
    const flags = cg.unit.dev ? metadataWord(cg, tid, valid, rt(fe, "lithrt_type_flags"), load) : load(tid);
    if (plain) {
      // Transcoded records have no generated shape. Literal shapes carry the flag even with methods.
      const record = cg.tmp(), literal = cg.tmp();
      cg.line(`${record} = icmp eq i32 ${tid}, ${TYPE_RECORD}`);
      cg.line(`${masked} = and i32 ${flags}, ${TYPE_FLAG_ANONYMOUS}`);
      cg.line(`${literal} = icmp ne i32 ${masked}, 0`);
      cg.line(`${result} = or i1 ${record}, ${literal}`);
    } else {
      cg.line(`${masked} = and i32 ${flags}, ${TYPE_STD_BRAND_MASK}`);
      cg.line(`${result} = lshr i32 ${masked}, ${TYPE_STD_BRAND_SHIFT}`);
    }
    cg.line(`br label %${done}`);
    const from = cg.curLabel;
    cg.startLabel(done);
    const invalid = cg.unit.dev ? "" : `, [ 0, %${read} ]`;
    cg.line(`${res} = phi ${plain ? "i1" : "i32"} [ 0, %${start} ], [ ${result}, %${from} ]${invalid}`);
  };
  t.set("meta.stdBrand", metadata(false));
  t.set("meta.isPlainObject", metadata(true));
  t.set("meta.sameClass", (fe, _i, [o], res) =>
    fe.cg.allocChecked(res, `call ptr ${rt(fe, "lithrt_slot_new")}(ptr ${heap(fe)}, i32 ${fe.cg.typeId(o!)}, i32 ${BIRTH_REGISTER_ZCT})`));
  // ---- BigInt (dev: a bigint value is a boxed Value) ----
  t.set("big.fromNumber", (fe, _i, [x], res) => emitBigResult(fe, "lithrt_bigint_from_number", `double ${x!}`, res));
  t.set("big.tryParse", (fe, _i, [s], res) => emitBigResult(fe, "lithrt_bigint_parse", `ptr ${s!}`, res, true));
  for (const [name, signed] of [["big.asIntN", true], ["big.asUintN", false]] as const) {
    t.set(name, (fe, _i, [bits, x], res) => {
      const { lo, hi } = bigReg(fe, x!);
      emitBigResult(fe, "lithrt_bigint_as_n", `i64 ${idx64(fe.cg, bits!)}, i1 zeroext ${signed}, i64 ${lo}, i64 ${hi}`, res, false, "Maximum BigInt size exceeded");
    });
  }
  // Literals and operators (primitives m1-lower-hir lowers to by type class): take both sides as BigReg, call the slow path, box the result
  t.set("big.lit", (fe, _i, [s], res) => emitBigResult(fe, "lithrt_bigint_parse", `ptr ${s!}`, res));
  BIG_BINARY_PRIMS.forEach((name, k) => {
    const op = BIGINT_OP_ADD + k;
    const invalid = op === BIGINT_OP_DIV || op === BIGINT_OP_REM ? "Division by zero" : op === BIGINT_OP_POW ? "Exponent must be positive" : undefined;
    t.set(`big.${name}`, (fe, _i, [x, y], res) => {
      const [a, b] = [bigReg(fe, x!), bigReg(fe, y!)];
      emitBigResult(fe, "lithrt_bigint_binary", `i32 ${op}, i64 ${a.lo}, i64 ${a.hi}, i64 ${b.lo}, i64 ${b.hi}`, res, false, "Maximum BigInt size exceeded", invalid);
    });
  });
  for (const [name, op] of [["big.neg", BIGINT_OP_NEG], ["big.not", BIGINT_OP_NOT]] as const) {
    t.set(name, (fe, _i, [x], res) => {
      const a = bigReg(fe, x!);
      emitBigResult(fe, "lithrt_bigint_unary", `i32 ${op}, i64 ${a.lo}, i64 ${a.hi}`, res, false, "Maximum BigInt size exceeded");
    });
  }
  const ICMP: Readonly<Record<string, string>> = { lt: "slt", le: "sle", gt: "sgt", ge: "sge" };
  for (const name of BIG_COMPARE_PRIMS) {
    t.set(`big.${name}`, (fe, _i, [x, y], res) => {
      const [a, b] = [bigReg(fe, x!), bigReg(fe, y!)];
      const c = fe.cg.assign(`call i32 ${rt(fe, "lithrt_bigint_compare")}(i64 ${a.lo}, i64 ${a.hi}, i64 ${b.lo}, i64 ${b.hi})`);
      fe.cg.line(`${res} = icmp ${ICMP[name]!} i32 ${c}, 0`);
    });
  }
  t.set("big.cmpNum", (fe, _i, [x, d], res) => {
    const cg = fe.cg;
    const a = bigReg(fe, x!);
    const [c, unordered, n] = [cg.tmp(), cg.tmp(), cg.tmp()];
    cg.line(`${c} = call i32 ${rt(fe, "lithrt_bigint_compare_number")}(i64 ${a.lo}, i64 ${a.hi}, double ${d!})`);
    cg.line(`${unordered} = icmp eq i32 ${c}, 2`); // x is NaN (cmp_f64 in bigint/mod.rs)
    cg.line(`${n} = sitofp i32 ${c} to double`);
    cg.line(`${res} = select i1 ${unordered}, double 0x${CANONICAL_NAN.toString(16).toUpperCase()}, double ${n}`);
  });
  t.set("big.toNumber", (fe, _i, [x], res) => {
    const r = bigReg(fe, x!);
    fe.cg.line(`${res} = call double ${rt(fe, "lithrt_bigint_to_number")}(i64 ${r.lo}, i64 ${r.hi})`);
  });
  t.set("big.toString", (fe, _i, [x, radix], res) => {
    const r = bigReg(fe, x!);
    fe.cg.line(`${res} = call ptr ${rt(fe, "lithrt_bigint_to_string")}(ptr ${heap(fe)}, i64 ${r.lo}, i64 ${r.hi}, i32 ${u32(fe.cg, radix!)}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(fe.cg, res, "invalid radix or string length");
  });

  // Byte storage reads and writes (std already bounds-checked, registry-defs.ts): little-endian is native order, integer reads sign-extend, integer writes take the low bits of ToInt32;
  // offsets and lengths are index parameters, already i64 here (emitIntrinsic)
  t.set("bytes.alloc", (fe, _i, [length], res) => {
    const cg = fe.cg;
    const size = cg.codec.narrow ? cg.tmp() : length!;
    if (cg.codec.narrow) {
      const fits = cg.assign(`icmp ule i64 ${length!}, 4294967295`);
      cg.guard(fits, RAISE_RANGE_ERROR, "RangeError: Invalid buffer length");
      cg.line(`${size} = trunc i64 ${length!} to i32`);
    }
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_bytes_new")}(ptr ${heap(fe)}, ${cg.codec.word} ${size}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "buffer allocation failed");
  });
  t.set("bytes.copy", (fe, _i, [dst, di, src, si, length]) => {
    const cg = fe.cg;
    const to = bytePointer(cg, dst!, di!), from = bytePointer(cg, src!, si!);
    byteAccess(cg, dst!, shared => {
      if (shared) return atomicBytes(cg, to, length!, { source: from });
      const move = llvmFn(cg, "llvm.memmove.p0.p0.i64", "void", ["ptr", "ptr", "i64", "i1"]);
      cg.line(`call void ${move}(ptr ${to}, ptr ${from}, i64 ${length}, i1 false)`);
    }, { source: src! });
  });
  t.set("bytes.isDetached", (fe, _i, [storage], res) => {
    const cg = fe.cg;
    cg.line(`${res} = icmp eq i32 ${sourceTag(cg, storage!)}, ${BYTES_DETACHED}`);
  });
  // Byte loads and stores follow the row's ByteElem (registry-defs.ts): the LLVM element type from bits / int; an integer load
  // whose result m3-narrow-int typed MTY_INT (REP_I64) is extended to i64, otherwise converted to double; an integer store of a
  // REP_I64 value keeps its low bits (the bits ToInt32 keeps), of a double goes through ToInt32.
  // A byte goes without asking whether the memory is shared: an unordered atomic byte access is the plain instruction on every
  // target, while the question stays in the loop as a load and a compare (LLVM merges the two arms, not the test).
  for (const d of INTRINSICS) {
    const e = d.elem;
    if (e === undefined) continue;
    const ty = e.int ? `i${e.bits}` : e.bits === 32 ? "float" : "double";
    if (e.access === "load") {
      t.set(d.name, (fe, i, [storage, offset], res) => {
        const cg = fe.cg;
        const p = bytePointer(cg, storage!, offset!);
        const v = ty === "double" ? res : cg.tmp();
        if (e.bits === 8) cg.line(`${v} = load atomic i8, ptr ${p} unordered, align 1, ${TBAA_BYTES}`);
        else byteAccess(cg, storage!, (shared) => {
          if (shared && e.any) sharedLoad(cg, `${v}.shared`, ty, e.bits, p);
          else if (shared) atomicLoad(cg, `${v}.shared`, ty, e.bits, p);
          else cg.line(`${v}.local = load ${ty}, ptr ${p}, align 1, ${TBAA_BYTES}`);
        }, { result: v, ty });
        if (ty === "double") return;
        const r = fe.body.result(i);
        if (e.int && r >= 0 && fe.body.valueRep(r) === REP_I64) cg.line(`${res} = ${e.signed ? "sext" : "zext"} ${ty} ${v} to i64`);
        else cg.line(`${res} = ${!e.int ? "fpext" : e.signed ? "sitofp" : "uitofp"} ${ty} ${v} to double`);
      });
      continue;
    }
    t.set(d.name, (fe, i, [storage, offset, value]) => {
      const cg = fe.cg;
      const p = bytePointer(cg, storage!, offset!);
      let w = value!;
      if (e.int) {
        const wide = fe.body.valueRep(fe.body.resolve(fe.body.listOperands(i)[2]!)) === REP_I64;
        if (!wide) w = cg.toInt32(w, "double");
        if (wide || e.bits !== 32) {
          const n = cg.assign(`trunc ${wide ? "i64" : "i32"} ${w} to ${ty}`);
          w = n;
        }
      } else if (ty === "float") {
        w = cg.tmp();
        cg.line(`${w} = fptrunc double ${value!} to float`);
      }
      if (e.bits === 8) {
        cg.line(`store atomic i8 ${w}, ptr ${p} unordered, align 1, ${TBAA_BYTES}`);
        return;
      }
      byteAccess(cg, storage!, (shared) => {
        if (shared && e.any) sharedStore(cg, w, ty, e.bits, p);
        else if (shared) atomicStore(cg, w, ty, e.bits, p);
        else cg.line(`store ${ty} ${w}, ptr ${p}, align 1, ${TBAA_BYTES}`);
      });
    });
  }
  t.set("bytes.len", (fe, _i, [storage], res) => {
    copy(fe.cg, res, "i64", byteLength(fe.cg, storage!));
  });
  t.set("bytes.fill", (fe, _i, [storage, offset, length, value]) => {
    const cg = fe.cg;
    const byte = cg.assign(`fptoui double ${value!} to i8`);
    const p = bytePointer(cg, storage!, offset!);
    byteAccess(cg, storage!, (shared) => {
      if (!shared) {
        cg.line(`call void ${llvmFn(cg, "llvm.memset.p0.i64", "void", ["ptr", "i8", "i64", "i1"])}(ptr ${p}, i8 ${byte}, i64 ${length!}, i1 false)`);
        return;
      }
      atomicBytes(cg, p, length!, { byte });
    });
  });

  t.set("str.len", (fe, _i, [s], res) => {
    fe.cg.line(`${res} = uitofp i32 ${fe.cg.stringLength(s!)} to double`);
  });
  t.set("str.code", (fe, _i, [s, k], res) => charCodeAt(fe.cg, s!, k!, res));
  t.set("ref.address", (fe, _i, [x], res) => fe.cg.line(`${res} = bitcast ${fe.cg.codec.word} ${x} to ${fe.cg.codec.numberType}`));
  t.set("ref.keep", () => {});
  t.set("string.at", (fe, _i, [s, d], res) => emitStringAt(fe.cg, s!, d!, res));
  t.set("string.hash", (fe, _i, [s], res) => { fe.cg.line(`${res} = add i32 ${emitStringHash(fe.cg, s!)}, 0`); });
  // The buffer of m3-string-builder: a Value array, element 0 is the total length (a number), then the segments
  t.set("strbuf.new", (fe, _i, [s0], res) => {
    const cg = fe.cg;
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_array_new")}(ptr ${heap(fe)}, i32 ${TYPE_VALUE_ARRAY}, i32 0, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "invalid array length");
    arrPush(cg, res, cg.box(cg.floatCast(stringLength(cg, s0!), "double", cg.codec.numberType), REP_F64));
    arrPush(cg, res, cg.box(s0!, REP_REF));
  });
  t.set("strbuf.append", (fe, _i, [buf, x], _res) => {
    const cg = fe.cg;
    const data = cg.arrayData(buf!);
    const e0 = cg.assign(`load ${cg.codec.word}, ptr ${data}, align ${cg.codec.align}, ${TBAA_ELEMS}`);
    const total = cg.floatCast(cg.unboxNumber(e0), cg.codec.numberType, "double");
    const sum = cg.assign(`fadd double ${total}, ${stringLength(cg, x!)}`);
    // The same failure as str.concat: a result over 2^32 - 1 code units (lithrt_string_concat returns null, stringLengthGuard)
    const fits = cg.assign(`fcmp ole double ${sum}, 4294967295.0`);
    cg.guard(fits, RAISE_RANGE_ERROR, "RangeError: Invalid string length");
    if (cg.codec.narrow) {
      const boxed = cg.box(cg.floatCast(sum, "double", "float"), REP_F64);
      cg.line(`store i32 ${boxed}, ptr ${data}, align 4, ${TBAA_ELEMS}`);
    } else {
      const nb = cg.assign(`bitcast double ${sum} to i64`);
      const ne = cg.assign(`add i64 ${nb}, ${i64Lit(DOUBLE_OFFSET)}`);
      cg.line(`store i64 ${ne}, ptr ${data}, align 8, ${TBAA_ELEMS}`);
    }
    arrPush(cg, buf!, cg.box(x!, REP_REF));
  });
  t.set("strbuf.string", (fe, _i, [buf], res) => {
    const cg = fe.cg;
    const data = cg.arrayData(buf!);
    const lp = cg.assign(`getelementptr inbounds i8, ptr ${buf!}, i64 ${OFF_ARRAY_LENGTH}`);
    const len = cg.assign(`load i32, ptr ${lp}, align 4, ${TBAA_SLOT}`);
    const parts = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr ${data}, i64 1`);
    const n = cg.assign(`sub i32 ${len}, 1`);
    cg.line(`${res} = call ptr ${rt(fe, "lithrt_string_concat_n")}(ptr ${heap(fe)}, ptr ${parts}, i32 ${n}, i32 ${BIRTH_REGISTER_ZCT})`);
    nonNull(cg, res, "Invalid string length");
  });
  for (const [kind, atom] of [["string", "str"], ["array", "arr"], ["number", "num"],
    ["boolean", "bool"], ["null", "nul"], ["undefined", "undef"], ["function", "fn"]] as const) {
    t.set("is." + kind, (fe, _i, [x], res) => {
      const atoms = emptyAtoms();
      atoms[atom] = true;
      copy(fe.cg, res, "i1", atomsPredicate(fe.cg, x!, atoms));
    });
  }
  return t;
}

/**
 * `s[d]` on a string (`s` the string pointer, `d` the index as double) into the i64 Value `res`: the one-code-unit
 * string when d is an integer in [0, length), else undefined. The element read of a string, shared by the
 * `string.at` intrinsic and the string rows of the property tables (m5-tables.ts) for canonical index names.
 */
export function emitStringAt(cg: CodeGen, s: string, d: string, res: string): void {
  const k = cg.assign(`call i32 ${cg.unit.useExternFn("llvm.fptoui.sat.i32.f64", "i32", ["double"])}(double ${d})`);
  const back = cg.assign(`uitofp i32 ${k} to double`);
  const exact = cg.assign(`fcmp oeq double ${back}, ${d}`);
  const len = cg.assign(`call i32 ${cg.unit.useRt("lithrt_string_length")}(ptr ${cg.heap()}, ptr ${s})`);
  const inr = cg.assign(`icmp ult i32 ${k}, ${len}`);
  const ok = cg.assign(`and i1 ${exact}, ${inr}`);
  const [yes, join] = [cg.newLabel("sat"), cg.newLabel("satj")];
  const from = cg.curLabel;
  cg.enterIf(ok, yes, join);
  const k1 = cg.assign(`add i32 ${k}, 1`);
  // One code unit of an index already checked against the length: only the allocation can fail.
  const p = cg.tmp();
  cg.allocChecked(p, `call ptr ${cg.unit.useRt("lithrt_string_slice")}(ptr ${cg.heap()}, ptr ${s}, i32 ${k}, i32 ${k1}, i32 ${BIRTH_REGISTER_ZCT})`);
  const v = cg.box(p, REP_REF);
  const end = cg.curLabel;
  cg.continueAt(join);
  cg.line(`${res} = phi ${cg.codec.word} [ ${cg.codec.undef}, %${from} ], [ ${v}, %${end} ]`);
}

const TABLE: ReadonlyMap<string, Emit> = buildTable();

/** Full names of PRIM / DERIVED with an emission rule (checked against the private declaration table by test/mir-registry.test.mjs). */
export function registryEmitterNames(): string[] {
  return [...TABLE.keys()].sort();
}

export function emitIntrinsic(fe: FuncEmitter, i: number): void {
  const id = fe.body.a(i);
  const info = intrinsicInfo(id);
  if (info === undefined) throw fe.ice(`unknown intrinsic ${id}`);
  const ops = fe.body.listOperands(i);
  const machine = info.reg !== undefined && info.reg.op >= 0;
  // The non-machine table has a fixed binary64 interface (including DataView).
  // Machine operations instead consume the target number type directly.
  // Index parameters always reach the emission table as i64: saturating conversion from f64 (negative and NaN give 0), integer representations (indexRep of m4-legalize-rep) take max(x, 0):
  // both give the same semantics (m3-narrow-int proves integer, not non-negative)
  const args = ops.map((v, k) => {
    const rep = fe.body.valueRep(fe.body.resolve(v));
    const arg = !machine && rep === REP_F64 ? fe.cg.floatCast(fe.val(v), fe.cg.codec.numberType, "double") : fe.val(v);
    if (!isIndexParam(info, k)) return arg;
    if (rep !== REP_I64) return idx64(fe.cg, arg);
    return fe.cg.assign(`call i64 ${llvmFn(fe.cg, "llvm.smax.i64", "i64", ["i64", "i64"])}(i64 ${fe.val(v)}, i64 0)`);
  });
  const result = fe.body.result(i);
  const res = result >= 0 ? `%v${result}` : fe.cg.tmp();
  const d = info.reg;
  if (d !== undefined && d.op >= 0) {
    emitMachine(fe.cg, SCALAR_OPS[d.op]!, args, res);
    return;
  }
  const emit = TABLE.get(info.name);
  if (emit === undefined) throw fe.ice(`registry intrinsic ${info.name} has no emitter`);
  if (info.indexResult !== true) {
    if (fe.cg.codec.narrow && result >= 0 && fe.body.valueRep(result) === REP_F64) {
      const wide = fe.cg.tmp();
      emit(fe, i, args, wide);
      fe.cg.line(`${res} = fptrunc double ${wide} to float`);
    } else emit(fe, i, args, res);
    return;
  }
  // Index result: the emission table produces i64; integer representations (m3-narrow-int) use it directly, f64 converts
  const raw = fe.cg.tmp();
  emit(fe, i, args, raw);
  if (result >= 0 && fe.body.valueRep(result) === REP_I64) copy(fe.cg, res, "i64", raw);
  else fe.cg.line(`${res} = uitofp i64 ${raw} to ${fe.cg.codec.numberType}`);
}

/**
 * Inline fast path of arr.push: with writable Value storage (any value) or Number storage (number value) and length < capacity, the same path as push_boxed in runtime object/array.rs:
 * a Value element is incremented and written into data[length] (Element::init), a Number writes f64, length + 1; growth, a first non-number write that boxes in place,
 * read-only or other kinds go to lith_cg_array_push (lithrt_array_push_value).
 */
function arrPush(cg: CodeGen, a: string, v: string): void {
  const push = (): void => {
    const st = cg.assign(`call i32 ${cg.unit.useExternFn(CG_ARRAY_PUSH, "i32", ["ptr", "ptr", cg.codec.word])}(ptr %iso, ptr ${a}, ${cg.codec.word} ${v})`);
    cg.checkStatus(st);
  };
  if (cg.codec.narrow) return push();
  const valPush = cg.newLabel("apushv");
  const numPush = cg.newLabel("apushn");
  const chkNum = cg.newLabel("apushchkn");
  const store = cg.newLabel("apushst");
  const slow = cg.newLabel("apushslow");
  const join = cg.newLabel("apushjoin");
  const { lp, len, cap, flags, tid } = cg.arrayHeader(a);
  const w = cg.writable(flags);
  const room = cg.assign(`icmp ult i32 ${len}, ${cap}`);
  const isVal = cg.assign(`icmp eq i32 ${tid}, ${TYPE_VALUE_ARRAY}`);
  const isNum = cg.assign(`icmp eq i32 ${tid}, ${TYPE_NUMBER_ARRAY}`);
  const num = cg.immediateNumber(v);
  const numOk = cg.assign(`and i1 ${isNum}, ${num}`);
  const kind = cg.assign(`or i1 ${isVal}, ${numOk}`);
  const ok = cg.assign(`and i1 ${kind}, ${w}`);
  const ok2 = cg.assign(`and i1 ${ok}, ${room}`);
  cg.enterIf(ok2, chkNum, slow);
  cg.enterIf(isVal, valPush, numPush);
  cg.retain(v);
  const valEnd = cg.curLabel;
  cg.line(`br label %${store}`);
  cg.startLabel(numPush);
  const bits = cg.assign(`sub i64 ${v}, ${i64Lit(DOUBLE_OFFSET)}`);
  cg.continueAt(store);
  const raw = cg.assign(`phi i64 [ ${v}, %${valEnd} ], [ ${bits}, %${numPush} ]`);
  const wide = cg.assign(`zext i32 ${len} to i64`);
  const ep = cg.arrayElement(a, `i64 ${wide}`);
  cg.line(`store i64 ${raw}, ptr ${ep}, align 8, ${TBAA_ELEMS}`);
  const n1 = cg.assign(`add i32 ${len}, 1`);
  cg.line(`store i32 ${n1}, ptr ${lp}, align 4, ${TBAA_SLOT}`);
  cg.line(`br label %${join}`);
  cg.startLabel(slow);
  push();
  cg.continueAt(join);
}

/**
 * charCodeAt: reads the byte directly for a flat ASCII string (TYPE_ASCII_STRING) with an integer index in [0, length); otherwise (UTF-16 / UTF-8 strings,
 * the NaN / truncation rules of out-of-range and non-integer indices) goes to lith_cg_char_code_at.
 */
function charCodeAt(cg: CodeGen, s: string, k: string, res: string): void {
  const fastL = cg.newLabel("ccfast");
  const slowL = cg.newLabel("ccslow");
  const join = cg.newLabel("ccjoin");
  const tid = cg.assign(`and i32 ${cg.typeFlags(s)}, ${TYPE_ID_MASK | HF_SHARED_ASCII}`);
  const isAscii = cg.assign(`icmp eq i32 ${tid}, ${TYPE_ASCII_STRING}`);
  const len = cg.stringLength(s);
  const { index, inBounds } = cg.exactIndex(k, "double", len);
  const ok = cg.assign(`and i1 ${isAscii}, ${inBounds}`);
  cg.enterIf(ok, fastL, slowL);
  const z = cg.assign(`zext i32 ${index} to i64`);
  const bp = cg.assign(`getelementptr inbounds ${LL_ASCII_STRING}, ptr ${s}, i32 0, i32 ${ASCII_STRING_BYTES_FIELD}, i64 ${z}`);
  const byte = cg.assign(`load i8, ptr ${bp}, align 1`);
  const fast = cg.assign(`uitofp i8 ${byte} to double`);
  cg.line(`br label %${join}`);
  cg.startLabel(slowL);
  const slowRes = cg.assign(`call double ${cg.unit.useExternFn(CG_CHAR_CODE_AT, "double", ["ptr", "ptr", "double"])}(ptr ${cg.heap()}, ptr ${s}, double ${k})`);
  cg.continueAt(join);
  cg.line(`${res} = phi double [ ${fast}, %${fastL} ], [ ${slowRes}, %${slowL} ]`);
}

/** Number of code units of a string (header length), f64. */
function stringLength(cg: CodeGen, s: string): string {
  return cg.assign(`uitofp i32 ${cg.stringLength(s)} to double`);
}
