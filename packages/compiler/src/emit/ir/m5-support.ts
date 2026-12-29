// Code generation support unit `lith_support.ll` of @typelith/compiler/emit: small functions the emitter calls in module units instead of expanding inline everywhere.
// Depends only on lith-abi constants and lithrt_* entries, no whole-program numbers, fixed content (the .o can be cached by content hash).
//   lith_cg_to_string: ToString on REP_VALUE.
//   lith_cg_array_get: the out-of-bounds semantics of arr.get (an index that is not an integer in [0, length) gives undefined) and boxed read by the current header kind;
//   lith_cg_type_error: throws TypeError through lith_cg_raise of the program root (the exception object is a std Error, built only in lith_cg_raise);
//   lith_cg_typeof / lith_cg_instanceof: typeof and preorder interval test on REP_VALUE;
//   lith_cg_array_set / lith_cg_array_push: arr.set semantics (i == length appends, out of bounds and non-integers throw RangeError,
//     a first non-number write boxes in place), through the self-counting lithrt_array_set_* / push_*; lith_cg_char_code_at: charCodeAt;
//   lith_cg_stack_exhausted: calls the runtime trap when the function entry stack check fails (does not return).

import {
  DOUBLE_OFFSET, HEAP_REF_MIN, LL_TYPE_INFO, OFF_ARRAY_LENGTH, OFF_TYPE_AND_FLAGS, TYPE_ID_MASK, TYPE_INFO_PREORDER_FIELD,
  STATUS_INVALID_ARGUMENT, STATUS_OK, STATUS_OUT_OF_MEMORY, STATUS_OVERFLOW, TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY, VAL_NULL,
} from "./m5-abi.gen.ts";
import {
  CG_ARRAY_ALLOC, CG_ARRAY_FILL, CG_ARRAY_GET, CG_ARRAY_LENGTH_ERROR, CG_ARRAY_PUSH, CG_ARRAY_SET, CG_CHAR_CODE_AT, CG_INSTANCEOF, CG_RAISE, CG_SHARED_LOAD, CG_SHARED_STORE, CG_STRING_HASH,
  CG_STACK_EXHAUSTED, CG_STATUS_ERROR, CG_STATUS_ERROR_AT, CG_RAISE_AT, CG_TO_NUMBER, CG_TO_STRING, CG_TYPE_ERROR, CG_TYPEOF, TYPE_COUNT, TYPE_INFOS, llGlobal,
} from "./m5-mangle.ts";
import { BIRTH_REGISTER_ZCT } from "../../mir/ir/ops.ts";
import { FNV_OFFSET, FNV_PRIME } from "../../mir/lowering/switch-dispatch.ts";
import type { RtBindingTable } from "../runtime/rt-signature.ts";
import { UnitBuilder, type EmittedUnit, type UnitOptions } from "./m5-unit.ts";

import { i64Lit, CodeGen, TBAA_SLOT, TYPE_MISMATCH_REASON } from "../functions/m5-codegen.ts";
import { emitLocatedRaise } from "../functions/m5-error-sites.ts";
import { atomsPredicate, emptyAtoms } from "../functions/m5-type-check.ts";
import { REP_F64 } from "../../mir/ir/ops.ts";

function numberBranch(unit: UnitBuilder, convert: boolean, label = "entry"): string {
  const cg = new CodeGen(unit);
  cg.startLabel(label);
  const number = atomsPredicate(cg, "%v", { ...emptyAtoms(), num: true });
  cg.enterIf(number, "number", "notnum");
  if (convert) {
    if (cg.codec.narrow) {
      const value = cg.codec.unboxNumber32(cg, "%v", REP_F64);
      cg.line(`%d = fpext float ${value} to double`);
    } else {
      cg.line(`%b = sub i64 %v, ${i64Lit(DOUBLE_OFFSET)}`);
      cg.line("%d = bitcast i64 %b to double");
    }
  }
  return cg.lines.join("\n");
}

/** `%tid`: the type id in the header of `object`. */
const headerTypeId = (object: string): string => `  %tfp = getelementptr inbounds i8, ptr ${object}, i64 ${OFF_TYPE_AND_FLAGS}
  %tf = load i32, ptr %tfp, align 4, ${TBAA_SLOT}
  %tid = and i32 %tf, ${TYPE_ID_MASK}`;

/** The kind argument of lith_cg_raise: selects the std language item (throwTypeError / throwReferenceError / throwRangeError). */
export const RAISE_TYPE_ERROR = 0;
export const RAISE_REFERENCE_ERROR = 1;
export const RAISE_RANGE_ERROR = 2;

/**
 * Exception hand-off of a `<module_init>` throw. `lithrt_isolate_exception` only borrows the pending
 * exception and `lithrt_isolate_set_exception(iso, VAL_HOLE)` releases the slot's 1-count, so the abort path first
 * takes its own count (`lithrt_gc_retain`), clears the slot, reports the value it now owns (`lithprog_report` may
 * run `toString` and allocate or throw), clears whatever that report left pending, then drops its own count. An FFI
 * callback's uncaught throw (m5-ffi.ts) is reported the same way.
 */
export function reportPending(unit: UnitBuilder, prefix = "pending"): string[] {
  const clear = `  call void ${unit.useRt("lithrt_isolate_set_exception")}(ptr %iso, ${unit.codec.word} ${unit.codec.hole})`;
  const report = `${prefix}.report`;
  const done = `${prefix}.done`;
  return [
    `  %${prefix}.exc = call ${unit.codec.word} ${unit.useRt("lithrt_isolate_exception")}(ptr %iso)`,
    `  %${prefix}.term = icmp eq ${unit.codec.word} %${prefix}.exc, ${unit.codec.exception}`,
    `  %${prefix}.hole = icmp eq ${unit.codec.word} %${prefix}.exc, ${unit.codec.hole}`,
    `  %${prefix}.skip = or i1 %${prefix}.term, %${prefix}.hole`,
    `  br i1 %${prefix}.skip, label %${done}, label %${report}`,
    `${report}:`,
    `  call void ${unit.useRt("lithrt_gc_retain")}(${unit.codec.word} %${prefix}.exc)`,
    clear,
    `  call void ${unit.useRt("lithprog_report")}(ptr %iso, ${unit.codec.word} %${prefix}.exc)`,
    clear,
    `  call void ${unit.useRt("lithrt_gc_release")}(ptr %iso, ${unit.codec.word} %${prefix}.exc)`,
    `  br label %${done}`,
    `${done}:`,
  ];
}

export const SUPPORT_UNIT = "lith_support";
/** Number#toString without an argument prints in base 10; array fill of a fresh number array starts at element 0. */
const RADIX_DECIMAL = 10;
const FILL_START = 0;
const FNV_OFFSET_I32 = FNV_OFFSET | 0;

export function emitSupportUnit(rt: RtBindingTable | undefined, options: UnitOptions = {}): EmittedUnit {
  const unit = new UnitBuilder(SUPPORT_UNIT, rt, options);
  const codec = unit.codec;
  // A null result signals a non-primitive, or a returning OOM trap with a pending terminal exception.
  unit.define(CG_TO_STRING, { ret: "ptr", params: ["ptr %heap", `${codec.word} %v`], linkage: "hidden" }, `${numberBranch(unit, true)}
  %s = call ptr ${unit.useRt("lithrt_number_to_string")}(ptr %heap, double %d, i32 ${RADIX_DECIMAL}, i32 ${BIRTH_REGISTER_ZCT})
  %full = icmp eq ptr %s, null
  br i1 %full, label %oom, label %text
text:
  ret ptr %s
oom:
  call void ${unit.useRt("lithrt_trap")}(ptr ${unit.cText("lith_trap_oom", "out of memory")}, i1 false)
  ret ptr null
notnum:
  %isstr = call zeroext i1 ${unit.useRt("lithrt_value_is_string")}(${codec.word} %v)
  br i1 %isstr, label %str, label %other
str:
  %p = inttoptr ${codec.word} %v to ptr
  ret ptr %p
other:
  switch ${codec.word} %v, label %obj [ ${codec.word} ${VAL_NULL}, label %null
                              ${codec.word} ${codec.undef}, label %undef
                              ${codec.word} ${codec.no}, label %false
                              ${codec.word} ${codec.yes}, label %true ]
null:
  ret ptr ${unit.strConst("null")}
undef:
  ret ptr ${unit.strConst("undefined")}
false:
  ret ptr ${unit.strConst("false")}
true:
  ret ptr ${unit.strConst("true")}
obj:
  ret ptr null
}`);

  unit.define(CG_TO_NUMBER, { ret: "zeroext i1", params: [`${codec.word} %v`, "ptr %out"], linkage: "hidden" }, `${numberBranch(unit, true)}
  store double %d, ptr %out, align 8
  ret i1 true
notnum:
  %isstr = call zeroext i1 ${unit.useRt("lithrt_value_is_string")}(${codec.word} %v)
  br i1 %isstr, label %str, label %other
str:
  %p = inttoptr ${codec.word} %v to ptr
  %parsed = call double ${unit.useRt("lithrt_number_parse")}(ptr %p)
  store double %parsed, ptr %out, align 8
  ret i1 true
other:
  switch ${codec.word} %v, label %obj [ ${codec.word} ${VAL_NULL}, label %zero
                              ${codec.word} ${codec.undef}, label %undef
                              ${codec.word} ${codec.no}, label %zero
                              ${codec.word} ${codec.yes}, label %one ]
undef:
  store double 0x7FF8000000000000, ptr %out, align 8
  ret i1 true
zero:
  store double 0.0, ptr %out, align 8
  ret i1 true
one:
  store double 1.0, ptr %out, align 8
  ret i1 true
obj:
  ret i1 false
}`);

  unit.define(CG_ARRAY_GET, { ret: codec.word, params: ["ptr %heap", "ptr %a", "double %i"], linkage: "hidden" }, `entry:
  %out = alloca ${codec.word}, align ${codec.align}
  %ge = fcmp oge double %i, 0.0
  %lt = fcmp olt double %i, 4294967295.0
  %inr = and i1 %ge, %lt
  br i1 %inr, label %int, label %undef
int:
  %u = fptoui double %i to i32
  %back = uitofp i32 %u to double
  %isint = fcmp oeq double %back, %i
  br i1 %isint, label %kind, label %undef
kind:
  %s0 = call i32 ${unit.useRt("lithrt_array_get_value")}(ptr %heap, ptr %a, i32 %u, ptr %out)
  %ok0 = icmp eq i32 %s0, 0
  br i1 %ok0, label %val_ok, label %undef
val_ok:
  %r0 = load ${codec.word}, ptr %out, align ${codec.align}
  ret ${codec.word} %r0
undef:
  ret ${codec.word} ${codec.undef}
}`);

  unit.define(CG_STACK_EXHAUSTED, { ret: "void", params: [], linkage: "hidden", attrs: " cold nounwind" }, `entry:
  call void ${unit.useRt("lithrt_trap")}(ptr ${unit.cText("lith_stack_exhausted_text", "call stack exhausted")}, i1 false)
  ret void
}`);
  moreSupport(unit);
  registrySupport(unit);
  return unit.finish(`; lith_support.ll: support functions of the emitter (generated by m5-support.ts, fixed content)\nsource_filename = "lith_support"\n`);
}

// Little-endian, like every target. Each unit (including a hot patch) owns only the helpers it calls.
export function sharedLoadFn(unit: UnitBuilder): string {
  if (!unit.isDefined(CG_SHARED_LOAD)) unit.define(CG_SHARED_LOAD, { ret: "i64", params: ["ptr %p", "i64 %n"], linkage: "private" }, `entry:
  br label %next
next:
  %i = phi i64 [ 0, %entry ], [ %i1, %next ]
  %v = phi i64 [ 0, %entry ], [ %v1, %next ]
  %at = getelementptr inbounds i8, ptr %p, i64 %i
  %b = load atomic i8, ptr %at unordered, align 1
  %w = zext i8 %b to i64
  %s = shl i64 %i, 3
  %part = shl i64 %w, %s
  %v1 = or i64 %v, %part
  %i1 = add i64 %i, 1
  %more = icmp ult i64 %i1, %n
  br i1 %more, label %next, label %done
done:
  ret i64 %v1
}`);
  return llGlobal(CG_SHARED_LOAD);
}

export function sharedStoreFn(unit: UnitBuilder): string {
  if (!unit.isDefined(CG_SHARED_STORE)) unit.define(CG_SHARED_STORE, { ret: "void", params: ["ptr %p", "i64 %n", "i64 %v"], linkage: "private" }, `entry:
  br label %next
next:
  %i = phi i64 [ 0, %entry ], [ %i1, %next ]
  %at = getelementptr inbounds i8, ptr %p, i64 %i
  %s = shl i64 %i, 3
  %part = lshr i64 %v, %s
  %b = trunc i64 %part to i8
  store atomic i8 %b, ptr %at unordered, align 1
  %i1 = add i64 %i, 1
  %more = icmp ult i64 %i1, %n
  br i1 %more, label %next, label %done
done:
  ret void
}`);
  return llGlobal(CG_SHARED_STORE);
}

// A failing Status may already carry an exception (including throw undefined or cooperative exit).
// Classify before loading or formatting either candidate message.
function statusError(unit: UnitBuilder, located: boolean): void {
  const codec = unit.codec;
  const args = located ? ["ptr %table", "i32 %typeMsg", "i32 %rangeMsg", "i32 %site"] : ["ptr %typeMsg", "ptr %rangeMsg"];
  const raise = (kind: number, msg: string): string => located
    ? `tail call void ${llGlobal(CG_RAISE_AT)}(ptr %iso, i32 ${kind}, ptr %table, i32 ${msg}, i32 %site)`
    : `tail call void ${llGlobal(CG_RAISE)}(ptr %iso, i32 ${kind}, ptr ${msg})`;
  unit.define(located ? CG_STATUS_ERROR_AT : CG_STATUS_ERROR, {
    ret: "void", params: ["ptr %iso", "i32 %status", ...args], linkage: "hidden", attrs: " cold noinline",
  }, `entry:
  %pending = call ${codec.word} ${unit.useRt("lithrt_isolate_exception")}(ptr %iso)
  %has = icmp ne ${codec.word} %pending, ${codec.hole}
  br i1 %has, label %done, label %classify
classify:
  switch i32 %status, label %type [ i32 ${STATUS_OVERFLOW}, label %range i32 ${STATUS_OUT_OF_MEMORY}, label %range ]
range:
  ${raise(RAISE_RANGE_ERROR, "%rangeMsg")}
  ret void
type:
  ${raise(RAISE_TYPE_ERROR, "%typeMsg")}
  ret void
done:
  ret void
}`);
}

/** The second batch of support functions (typeof / instanceof, array writes, charCodeAt). */
function moreSupport(unit: UnitBuilder): void {
  const codec = unit.codec;
  const cg = new CodeGen(unit);
  const ref = codec.isHeap(cg, "%v");
  const raiseFn = unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"]);
  const raise = (kind: number, msg: string): string =>
    `call void ${raiseFn}(ptr %iso, i32 ${kind}, ptr ${unit.errorText(msg)})`;
  unit.define(CG_TYPE_ERROR, { ret: "void", params: ["ptr %iso"], linkage: "hidden", attrs: " cold noinline" }, `entry:
  tail ${raise(RAISE_TYPE_ERROR, TYPE_MISMATCH_REASON)}
  ret void
}`);
  statusError(unit, false);
  if (!unit.numbering) {
    emitLocatedRaise(unit);
    statusError(unit, true);
  }
  // lithrt_array_set_length refuses an array only when it is frozen; any other failure is the length itself
  unit.define(CG_ARRAY_LENGTH_ERROR, { ret: "void", params: ["ptr %iso", "i32 %status"], linkage: "hidden" }, `entry:
  %frozen = icmp eq i32 %status, ${STATUS_INVALID_ARGUMENT}
  br i1 %frozen, label %type, label %range
type:
  ${raise(RAISE_TYPE_ERROR, "Cannot assign to read only property 'length' of object '[object Array]'")}
  ret void
range:
  ${raise(RAISE_RANGE_ERROR, "invalid array length")}
  ret void
}`);

  unit.define(CG_TYPEOF, { ret: "ptr", params: ["ptr %heap", `${codec.word} %v`], linkage: "hidden" }, `${numberBranch(unit, false)}
  ret ptr ${unit.strConst("number")}
notnum:
  %ref = icmp uge ${codec.word} %v, ${i64Lit(HEAP_REF_MIN)}
  br i1 %ref, label %obj, label %special
special:
  switch ${codec.word} %v, label %undef [ ${codec.word} ${VAL_NULL}, label %object
                                ${codec.word} ${codec.no}, label %bool
                                ${codec.word} ${codec.yes}, label %bool ]
undef:
  ret ptr ${unit.strConst("undefined")}
bool:
  ret ptr ${unit.strConst("boolean")}
obj:
  %isstr = call zeroext i1 ${unit.useRt("lithrt_value_is_string")}(${codec.word} %v)
  br i1 %isstr, label %str, label %notstr
str:
  ret ptr ${unit.strConst("string")}
notstr:
  %isfn = call zeroext i1 ${unit.useRt("lithrt_value_is_function")}(ptr %heap, ${codec.word} %v)
  br i1 %isfn, label %fn, label %notfn
fn:
  ret ptr ${unit.strConst("function")}
notfn:
  %isbig = call zeroext i1 ${unit.useRt("lithrt_value_is_bigint")}(${codec.word} %v)
  br i1 %isbig, label %big, label %object
big:
  ret ptr ${unit.strConst("bigint")}
object:
  ret ptr ${unit.strConst("object")}
}`);

  unit.define(CG_INSTANCEOF, { ret: "i1", params: [`${codec.word} %v`, "i32 %lo", "i32 %hi"], linkage: "hidden" }, `entry:
${cg.lines.join("\n")}
  br i1 ${ref}, label %obj, label %no
obj:
  %p = inttoptr ${codec.word} %v to ptr
${headerTypeId("%p")}
  %cnt = load i32, ptr ${unit.useExternData(TYPE_COUNT, "i32")}, align 4
  %inb = icmp ult i32 %tid, %cnt
  br i1 %inb, label %range, label %no
range:
  %prep = getelementptr inbounds [0 x ${LL_TYPE_INFO}], ptr ${unit.useExternData(TYPE_INFOS, `[0 x ${LL_TYPE_INFO}]`)}, ${codec.word} 0, i32 %tid, i32 ${TYPE_INFO_PREORDER_FIELD}
  %pre = load i32, ptr %prep, align 4
  %d = sub i32 %pre, %lo
  %w = sub i32 %hi, %lo
  %in = icmp ult i32 %d, %w
  ret i1 %in
no:
  ret i1 false
}`);

  unit.define(CG_ARRAY_SET, { ret: "i32", params: ["ptr %iso", "ptr %a", "double %i", `${codec.word} %v`], linkage: "hidden" }, `entry:
  %heap = ${codec.heapAddress}
${headerTypeId("%a")}
  %tidoff = sub i32 %tid, ${TYPE_VALUE_ARRAY}
  %isarr = icmp ult i32 %tidoff, ${TYPE_NUMBER_ARRAY - TYPE_VALUE_ARRAY + 1}
  br i1 %isarr, label %arr, label %badelem
arr:
  %lp = getelementptr inbounds i8, ptr %a, ${codec.word} ${OFF_ARRAY_LENGTH}
  %len = load i32, ptr %lp, align 4
  %ge = fcmp oge double %i, 0.0
  %lt = fcmp olt double %i, 4294967295.0
  %inr = and i1 %ge, %lt
  br i1 %inr, label %int, label %badindex
int:
  %u = fptoui double %i to i32
  %back = uitofp i32 %u to double
  %isint = fcmp oeq double %back, %i
  %notpast = icmp ule i32 %u, %len
  %okidx = and i1 %isint, %notpast
  br i1 %okidx, label %kind, label %badindex
kind:
  %push = icmp eq i32 %u, %len
  br i1 %push, label %val_push, label %val_set
val_push:
  %s0 = call i32 ${unit.useRt("lithrt_array_push_value")}(ptr %heap, ptr %a, ${codec.word} %v)
  br label %done
val_set:
  %s1 = call i32 ${unit.useRt("lithrt_array_set_value")}(ptr %heap, ptr %a, i32 %u, ${codec.word} %v)
  br label %done
done:
  %st = phi i32 [ %s0, %val_push ], [ %s1, %val_set ]
  %fine = icmp eq i32 %st, 0
  br i1 %fine, label %ok, label %badelem
ok:
  ret i32 0
badindex:
  ${raise(RAISE_RANGE_ERROR, "array index is negative, not an integer, or past the end")}
  ret i32 1
badelem:
  ${raise(RAISE_TYPE_ERROR, "value does not match the array's element type")}
  ret i32 1
}`);

  unit.define(CG_ARRAY_PUSH, { ret: "i32", params: ["ptr %iso", "ptr %a", `${codec.word} %v`], linkage: "hidden" }, `entry:
  %lp = getelementptr inbounds i8, ptr %a, ${codec.word} ${OFF_ARRAY_LENGTH}
  %len = load i32, ptr %lp, align 4
  %d = uitofp i32 %len to double
  %r = call i32 ${llGlobal(CG_ARRAY_SET)}(ptr %iso, ptr %a, double %d, ${codec.word} %v)
  ret i32 %r
}`);

  unit.define(CG_CHAR_CODE_AT, { ret: "double", params: ["ptr %heap", "ptr %s", "double %i"], linkage: "hidden" }, `entry:
  %nan = fcmp uno double %i, 0.0
  %t0 = call double ${unit.useExternFn("llvm.trunc.f64", "double", ["double"])}(double %i)
  %t = select i1 %nan, double 0.0, double %t0
  %n = call i32 ${unit.useRt("lithrt_string_length")}(ptr %heap, ptr %s)
  %nd = uitofp i32 %n to double
  %ge = fcmp oge double %t, 0.0
  %lt = fcmp olt double %t, %nd
  %in = and i1 %ge, %lt
  br i1 %in, label %get, label %out
get:
  %u = fptoui double %t to i32
  %c = call i32 ${unit.useRt("lithrt_string_code_unit")}(ptr %heap, ptr %s, i32 %u)
  %cd = uitofp i32 %c to double
  ret double %cd
out:
  ret double 0x7FF8000000000000
}`);

  // FNV-1a over the code units, 0 mapped to 1: lith-runtime object/string/mod.rs hash (switch-dispatch.ts stringHash for literals)
  unit.define(CG_STRING_HASH, { ret: "i32", params: ["ptr %heap", "ptr %s"], linkage: "hidden" }, `entry:
  %n = call i32 ${unit.useRt("lithrt_string_length")}(ptr %heap, ptr %s)
  br label %loop
loop:
  %i = phi i32 [ 0, %entry ], [ %i1, %body ]
  %h = phi i32 [ ${FNV_OFFSET_I32}, %entry ], [ %h1, %body ]
  %more = icmp ult i32 %i, %n
  br i1 %more, label %body, label %done
body:
  %u = call i32 ${unit.useRt("lithrt_string_code_unit")}(ptr %heap, ptr %s, i32 %i)
  %x = xor i32 %h, %u
  %h1 = mul i32 %x, ${FNV_PRIME}
  %i1 = add i32 %i, 1
  br label %loop
done:
  %zero = icmp eq i32 %h, 0
  %r = select i1 %zero, i32 1, i32 %h
  ret i32 %r
}`);
}

/**
 * Support functions of registry primitives (emit/ir/m5-registry.ts):
 *   lith_cg_array_alloc(heap, kind, n): arr.alloc, a new array; Value storage elements are undefined, number
 *     storage is zeroed; null on failure (invalid length);
 *   lith_cg_array_fill(iso, a, v, start, end): arr.fill, bulk write for number arrays, otherwise by the storage checks of lith_cg_array_set (status ≠ 0 means the exception is set).
 */
function registrySupport(unit: UnitBuilder): void {
  const codec = unit.codec;
  unit.define(CG_ARRAY_ALLOC, { ret: "ptr", params: ["ptr %heap", "i32 %kind", "i32 %n"], linkage: "hidden" }, `entry:
  %a = call ptr ${unit.useRt("lithrt_array_new")}(ptr %heap, i32 %kind, i32 %n, i32 ${BIRTH_REGISTER_ZCT})
  %null = icmp eq ptr %a, null
  br i1 %null, label %done, label %init
init:
  switch i32 %kind, label %done [ i32 ${TYPE_NUMBER_ARRAY}, label %num ]
num:
  %s1 = call i32 ${unit.useRt("lithrt_array_fill_number")}(ptr %heap, ptr %a, double 0.0, i32 ${FILL_START}, i32 %n)
  br label %done
done:
  ret ptr %a
}`);

  unit.define(CG_ARRAY_FILL, { ret: "i32", params: ["ptr %iso", "ptr %a", `${codec.word} %v`, "i32 %start", "i32 %end"], linkage: "hidden" }, `entry:
  %nonempty = icmp ult i32 %start, %end
  br i1 %nonempty, label %kind, label %done
kind:
${headerTypeId("%a")}
  %numeric = icmp eq i32 %tid, ${TYPE_NUMBER_ARRAY}
  br i1 %numeric, label %check, label %notnum
${numberBranch(unit, true, "check")}
  %heap = ${codec.heapAddress}
  %status = call i32 ${unit.useRt("lithrt_array_fill_number")}(ptr %heap, ptr %a, double %d, i32 %start, i32 %end)
  %ok = icmp eq i32 %status, ${STATUS_OK}
  br i1 %ok, label %done, label %notnum
notnum:
  br label %loop
loop:
  %k = phi i32 [ %start, %notnum ], [ %k1, %next ]
  %more = icmp ult i32 %k, %end
  br i1 %more, label %body, label %done
body:
  %indexDouble = uitofp i32 %k to double
  %st = call i32 ${llGlobal(CG_ARRAY_SET)}(ptr %iso, ptr %a, double %indexDouble, ${codec.word} %v)
  %bad = icmp ne i32 %st, 0
  br i1 %bad, label %fail, label %next
next:
  %k1 = add i32 %k, 1
  br label %loop
fail:
  ret i32 %st
done:
  ret i32 0
}`);
}
