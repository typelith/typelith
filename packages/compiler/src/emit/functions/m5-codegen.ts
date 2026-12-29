import { slotWords } from "../objects/m5-slot-layout.ts";
import { joinF64, splitF64 } from "../../hir/tree/ops.ts";
// Low-level code generation state of @typelith/compiler/emit: representation -> LLVM type, the exception result, boxing / checked unboxing,
// exception exits. Shared by the function body emitter, adapter entries and dispatch tables. The exception exit is "the exception target label of the current block":
// outside a try it is the function's single `exc`, inside a try the landing block `lp<handler>` shared by the handler (reads and clears the pending exception and jumps to the handler).
// TypeError / ReferenceError / RangeError are always thrown through raise -> lith_cg_raise of the support unit (the exception object is built only there).

import {
  BIRTH_REGISTER_ZCT, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_U32, REP_VALUE, REP_VOID,
} from "../../mir/ir/ops.ts";
import { VAL32_TAG_MASK, JS_FLOAT, ARRAY_OBJECT_CAPACITY_FIELD, HF_READ_ONLY, OFF_ARRAY_DATA, OFF_ARRAY_LENGTH, TYPE_ID_MASK, CANONICAL_NAN, DOUBLE_OFFSET, HF_STATIC, IMMORTAL_COUNT, OFF_BOX_VALUE, OFF_SLOTS, OFF_STRING_LENGTH, OFF_TYPE_AND_FLAGS, STATUS_OK, TYPE_ASCII_STRING, TYPE_UTF8_STRING, TYPE_BOXED_I32, TYPE_BOXED_I64 } from "../ir/m5-abi.gen.ts";
import type { ValueCodec } from "../ir/m5-value-codec.ts";
import { CG_RAISE, CG_RAISE_AT, CG_STATUS_ERROR, CG_STATUS_ERROR_AT, CG_TYPE_ERROR } from "../ir/m5-mangle.ts";
import { RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import { utf8OffsetToLineCol } from "../../fe/diag.ts";
import type { UnitBuilder } from "../ir/m5-unit.ts";

type GuardMessage = string | { boxed: string; ifUndefined: string };

export const TYPE_MISMATCH_REASON = "value does not match its declared type";
const RAISE_PREFIX: readonly string[] = ["TypeError: ", "ReferenceError: ", "RangeError: "];
export const TYPE_MISMATCH = `TypeError: ${TYPE_MISMATCH_REASON}`;

export function i64Lit(v: bigint): string {
  return BigInt.asIntN(64, v).toString();
}

export function f64Hex(lo: number, hi: number): string {
  const bits = (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
  return `0x${bits.toString(16).toUpperCase().padStart(16, "0")}`;
}


/**
 * Type-based alias information (TBAA, metadata at the end of each unit, UNIT_METADATA in m5-unit.ts): managed slots (object fields, global slots and TDZ flags, capture boxes, local slots,
 * and object headers), byte storage data (`bytes.*`, typed array elements) and array element storage never overlap; each has a tag, so LLVM can move field /
 * global reads and the checks on them out of loops that write elements. Untagged accesses still alias everything; memory outside the three kinds is not tagged.
 */
export const TBAA_SLOT = "!tbaa !4";
export const TBAA_BYTES = "!tbaa !5";
/** Array element storage (the fast path of `arr.get / arr.set`): neither a managed slot nor byte storage. */
export const TBAA_ELEMS = "!tbaa !7";

/** Low-level code generation state: lines, labels, temporaries, exception exits. Shared by function bodies and adapter entries. */
export class CodeGen {
  readonly unit: UnitBuilder;
  readonly codec: ValueCodec;
  readonly lines: string[] = [];
  readonly prologue: string[] = [];
  private tmpCounter = 0;
  private labelCounter = 0;
  /** Exception target labels in use (`exc` or `lp<handler>`). */
  readonly excTargets = new Set<string>();
  /** Exception target of the current block. */
  excLabel = "exc";
  curLabel = "entry";
  needHeap = false;
  /** The function has its own `ptr %heap` parameter (the field predicate `field.accepts.*` of TypeInfo.members): heap() then does not load it from %iso at the start. */
  heapParam = false;
  needGlobals = false;

  constructor(unit: UnitBuilder) {
    this.unit = unit;
    this.codec = unit.codec;
  }

  tmp(): string { return `%t${this.tmpCounter++}`; }
  newLabel(base: string): string { return `${base}.${this.labelCounter++}`; }
  line(s: string): void { this.lines.push(`  ${s}`); }
  /** Materialize an SSA expression at the current insertion point. */
  assign(expr: string): string {
    const result = this.tmp();
    this.line(`${result} = ${expr}`);
    return result;
  }

  /** Val32 boxed i32s need a heap check in addition to this immediate test. */
  immediateNumber(value: string): string {
    if (!this.codec.narrow) return this.assign(`icmp uge i64 ${value}, ${i64Lit(DOUBLE_OFFSET)}`);
    const tag = this.assign(`and i32 ${value}, ${VAL32_TAG_MASK}`);
    return this.assign(`icmp ne i32 ${tag}, 0`);
  }

  /** Decode a checked numeric Value to the target's native number representation. */
  unboxNumber(value: string): string {
    if (this.codec.narrow) return this.codec.unboxNumber32(this, value, REP_F64);
    const bits = this.assign(`sub i64 ${value}, ${i64Lit(DOUBLE_OFFSET)}`);
    return this.assign(`bitcast i64 ${bits} to double`);
  }

  /** A counted loop version traverses exactly the nonempty prefix [0, n). */
  nonemptyPrefix(start: string, n: string): string {
    const firstIndex = 0;
    const zero = this.assign(`icmp eq i64 ${start}, ${firstIndex}`);
    const more = this.assign(`icmp ult i64 ${start}, ${n}`);
    return this.assign(`and i1 ${zero}, ${more}`);
  }

  /** An object header's type-and-flags word. */
  typeFlags(object: string): string {
    const field = this.assign(`getelementptr inbounds i8, ptr ${object}, i64 ${OFF_TYPE_AND_FLAGS}`);
    return this.assign(`load i32, ptr ${field}, align 4, ${TBAA_SLOT}`);
  }

  typeId(object: string): string {
    return this.assign(`and i32 ${this.typeFlags(object)}, ${TYPE_ID_MASK}`);
  }

  /** A string's length in code units, i32. */
  stringLength(string: string): string {
    const field = this.assign(`getelementptr inbounds i8, ptr ${string}, i64 ${OFF_STRING_LENGTH}`);
    return this.assign(`load i32, ptr ${field}, align 4, ${TBAA_SLOT}`);
  }

  objectSlot(object: string, slot: number): string {
    return this.assign(`getelementptr inbounds i8, ptr ${object}, i64 ${OFF_SLOTS + this.codec.align * slot}`);
  }

  closureSlot(closure: string, slot: number): string {
    return this.assign(`getelementptr inbounds i8, ptr ${closure}, i64 ${this.codec.layout.OFF_CLOSURE_SLOTS + this.codec.align * slot}`);
  }

  arrayData(array: string): string {
    const field = this.assign(`getelementptr inbounds i8, ptr ${array}, i64 ${OFF_ARRAY_DATA}`);
    return this.assign(`load ptr, ptr ${field}, align ${this.codec.align}, ${TBAA_SLOT}`);
  }

  arrayElement(array: string, index: string): string {
    return this.assign(`getelementptr inbounds ${this.codec.word}, ptr ${this.arrayData(array)}, ${index}`);
  }

  arrayHeader(array: string) {
    const lp = this.assign(`getelementptr inbounds i8, ptr ${array}, i64 ${OFF_ARRAY_LENGTH}`);
    const len = this.assign(`load i32, ptr ${lp}, align 4, ${TBAA_SLOT}`);
    const layout = this.codec.layout.LL_ARRAY_OBJECT;
    const cp = this.assign(`getelementptr inbounds ${layout}, ptr ${array}, i32 0, i32 ${ARRAY_OBJECT_CAPACITY_FIELD}`);
    const cap = this.assign(`load i32, ptr ${cp}, align 4, ${TBAA_SLOT}`);
    const flags = this.typeFlags(array);
    const tid = this.assign(`and i32 ${flags}, ${TYPE_ID_MASK}`);
    return { lp, len, cap, flags, tid };
  }

  writable(flags: string): string {
    const ro = this.assign(`and i32 ${flags}, ${HF_READ_ONLY | HF_STATIC}`);
    return this.assign(`icmp eq i32 ${ro}, 0`);
  }

  /** A poisoned fptoui must be frozen before branching. Only an exact round trip admits the index. */
  exactIndex(value: string, type: string, length: string) {
    const converted = this.assign(`fptoui ${type} ${value} to i32`);
    const index = this.assign(`freeze i32 ${converted}`);
    const back = this.assign(`uitofp i32 ${index} to ${type}`);
    const exact = this.assign(`fcmp oeq ${type} ${back}, ${value}`);
    const below = this.assign(`icmp ult i32 ${index}, ${length}`);
    return { index, inBounds: this.assign(`and i1 ${exact}, ${below}`) };
  }

  startLabel(label: string): void {
    this.lines.push(`${label}:`);
    this.curLabel = label;
  }

  /** Emit the true arm first. The caller still owns both terminators. */
  enterIf(condition: string, yes: string, no: string): void {
    this.line(`br i1 ${condition}, label %${yes}, label %${no}`);
    this.startLabel(yes);
  }

  continueAt(label: string): void {
    this.line(`br label %${label}`);
    this.startLabel(label);
  }

  number(kind: string, defKey: string, field: string, symbol: string): string {
    const operand = this.unit.useNumber(kind, defKey, field, symbol);
    if (this.unit.numbering !== undefined) return operand;
    return this.assign(`load i32, ptr ${operand}, align 4`);
  }

  heap(): string {
    if (!this.heapParam) this.needHeap = true;
    return "%heap";
  }

  globalsBase(): string {
    this.needGlobals = true;
    return "%gbase";
  }

  /** A dev global descriptor belongs to its defining image, including imported globals and TDZ flags. */
  imageSlot(descriptor: string): string {
    const image = this.tmp(), slotPtr = this.tmp(), slot = this.tmp();
    const imagesPtr = this.tmp(), images = this.tmp(), basePtr = this.tmp(), base = this.tmp(), result = this.tmp();
    this.line(`${image} = load i32, ptr ${descriptor}, align 4`);
    this.line(`${slotPtr} = getelementptr inbounds { i32, i32 }, ptr ${descriptor}, i32 0, i32 1`);
    this.line(`${slot} = load i32, ptr ${slotPtr}, align 4`);
    this.line(`${imagesPtr} = getelementptr inbounds i8, ptr %iso, ${this.codec.word} ${this.codec.layout.OFF_ISOLATE_IMAGES}`);
    this.line(`${images} = load ptr, ptr ${imagesPtr}, align ${this.codec.align}`);
    this.line(`${basePtr} = getelementptr inbounds ptr, ptr ${images}, i32 ${image}`);
    this.line(`${base} = load ptr, ptr ${basePtr}, align ${this.codec.align}`);
    this.line(`${result} = getelementptr inbounds ${this.codec.word}, ptr ${base}, i32 ${slot}`);
    return result;
  }

  prologueText(): string[] {
    const out: string[] = [];
    if (this.needHeap) out.push(`  %heap = ${this.codec.heapAddress}`);
    if (this.needGlobals) out.push(`  %gbase = load ptr, ptr %iso, align ${this.codec.align}`);
    return [...out, ...this.prologue];
  }

  get excUsed(): boolean { return this.excTargets.size > 0; }

  /** Jumps to the current exception target (the exception is already set on the isolate). */
  gotoExc(): void {
    this.excTargets.add(this.excLabel);
    this.line(`br label %${this.excLabel}`);
  }

  boxBigInt(lo: string, hi: string): string {
    const value = this.assign(`call ${this.codec.word} ${this.unit.useRt("lithrt_bigint_box")}(ptr %iso, i64 ${lo}, i64 ${hi})`);
    return this.checkedResult(value, REP_VALUE);
  }

  unboxBigInt(v: string, message = "TypeError: value is not a BigInt"): string {
    const out = this.tmp();
    this.prologue.push(`  ${out} = alloca [2 x i64], align 8`);
    const status = this.assign(`call i32 ${this.unit.useRt("lithrt_bigint_reg")}(${this.codec.word} ${v}, ptr ${out})`);
    this.guard(this.assign(`icmp eq i32 ${status}, ${STATUS_OK}`), RAISE_TYPE_ERROR, message);
    return out;
  }

  unboxBigIntLow(v: string, unsignedFor?: string): string {
    const out = this.unboxBigInt(v, unsignedFor === undefined ? undefined : `TypeError: ${unsignedFor}: expected bigint`);
    if (unsignedFor !== undefined) {
      const hp = this.assign(`getelementptr inbounds i64, ptr ${out}, i64 1`);
      const hi = this.assign(`load i64, ptr ${hp}, align 8`);
      this.guard(this.assign(`icmp eq i64 ${hi}, ${i64Lit(0n)}`), RAISE_TYPE_ERROR, `TypeError: ${unsignedFor}: u64 bigint out of range`);
    }
    return this.assign(`load i64, ptr ${out}, align 8`);
  }

  /** Jumps to the exception target when the condition is true. */
  branchExc(cond: string): void {
    this.excTargets.add(this.excLabel);
    const next = this.newLabel("ok");
    this.line(`br i1 ${cond}, label %${this.excLabel}, label %${next}, !prof !0`);
    this.startLabel(next);
  }

  /**
   * A runtime entry failed (`cond` true): if the entry set an exception, take the exception exit; if not (low-level `lithrt_*` returning Status ≠ 0, null or token 0
   * set none), set a JS error from the status first, so VAL_HOLE never escapes as an exception value and the caller keeps the reason.
   * `status` is i32 text (omit or pass "-1" without a status code): overflow and out of memory (4, 7) set RangeError, others TypeError.
   */
  failIf(cond: string, entry: string, status?: string, why = `${entry} failed`): void {
    const fail = this.newLabel("rtfail"), ok = this.newLabel("rtok");
    this.line(`br i1 ${cond}, label %${fail}, label %${ok}, !prof !0`);
    this.startLabel(fail);
    if (status !== undefined && status !== "-1") {
      const site = this.errorSite();
      const type = this.unit.errorText(why);
      const range = this.unit.errorText(`${entry} failed`);
      if (site === undefined) {
        const helper = this.unit.useExternFn(CG_STATUS_ERROR, "void", ["ptr", "i32", "ptr", "ptr"]);
        this.line(`call void ${helper}(ptr %iso, i32 ${status}, ptr ${type}, ptr ${range}) cold`);
      } else {
        const helper = this.unit.useExternFn(CG_STATUS_ERROR_AT, "void", ["ptr", "i32", "ptr", "i32", "i32", "i32"]);
        const errors = this.unit.errors;
        this.line(`call void ${helper}(ptr %iso, i32 ${status}, ptr ${errors.table}, i32 ${errors.message(type)}, i32 ${errors.message(range)}, i32 ${site}) cold`);
      }
      this.gotoExc();
      this.startLabel(ok);
      return;
    }
    const e = this.tmp(), has = this.tmp(), raise = this.newLabel("rtraise");
    this.line(`${e} = call ${this.codec.word} ${this.unit.useRt("lithrt_isolate_exception")}(ptr %iso)`);
    this.line(`${has} = icmp ne ${this.codec.word} ${e}, ${this.codec.hole}`);
    this.excTargets.add(this.excLabel);
    this.line(`br i1 ${has}, label %${this.excLabel}, label %${raise}`);
    this.startLabel(raise);
    this.raise(RAISE_TYPE_ERROR, `TypeError: ${why}`);
    this.startLabel(ok);
  }

  /**
   * A terminal failure (`cond` true): `lithrt_trap` prints `lith: trap: <text>` and ends the program with exit
   * code 2. In a worker or embedded isolate it returns after requesting the exit and setting VAL_EXCEPTION;
   * the edge then takes the cooperative-exit path, which never enters a JS handler (landing pads test for it).
   * This keeps MIR's effect model honest: an operation without EFF_THROWS has no catchable failure.
   * `cleanup` runs first: nobody else owns what it gives back when the program goes on.
   */
  terminalIf(cond: string, symbol: string, text: string, cleanup?: string): void {
    const fail = this.newLabel("trap"), ok = this.newLabel("ok");
    this.line(`br i1 ${cond}, label %${fail}, label %${ok}, !prof !0`);
    this.startLabel(fail);
    if (cleanup !== undefined) this.line(cleanup);
    this.line(`call void ${this.unit.useRt("lithrt_trap")}(ptr ${this.unit.cText(symbol, text)}, i1 false)`);
    this.excTargets.add(this.excLabel);
    this.line(`br label %${this.excLabel}`);
    this.startLabel(ok);
  }

  /**
   * A fixed-size heap allocation (`lithrt_gc_alloc`, `lithrt_slot_new`, a literal's `lithrt_array_new`) is
   * EFF_ALLOC without EFF_THROWS in mir/ir/ops.ts, and the Birth window of the certificate relies on that. A null
   * result (heap exhausted; an invalid type or Birth is a compiler bug) is therefore terminal, as heap
   * exhaustion is in V8, and never a catchable RangeError or a store through null.
   */
  allocChecked(result: string, call: string, cleanup?: string): void {
    this.line(`${result} = ${call}`);
    const nul = this.tmp();
    this.line(`${nul} = icmp eq ptr ${result}, null`);
    this.terminalIf(nul, "lith_trap_oom", "out of memory", cleanup);
  }

  /** Source offsets come from the MIR instruction or terminator, independently of DWARF. */
  where = "";
  lineStarts: Uint32Array | undefined;
  site = -1;

  private errorSite(): number | undefined {
    if (!this.unit.dev || !this.lineStarts || this.site < 0) return undefined;
    const { line } = utf8OffsetToLineCol(this.lineStarts, undefined, this.site);
    return this.unit.errors.place(this.unit, this.where, line);
  }

  /** Sets an error (kind: RAISE_* of m5-support.ts; message includes the error name prefix) and jumps to the exception target. */
  raise(kind: number, message: GuardMessage): void {
    const site = this.errorSite();
    if (kind === RAISE_TYPE_ERROR && message === TYPE_MISMATCH && site === undefined) {
      this.line(`call void ${this.unit.useExternFn(CG_TYPE_ERROR, "void", ["ptr"])}(ptr %iso) cold`);
      this.gotoExc();
      return;
    }
    const operand = (text: string): string => {
      const ref = this.unit.errorText(text.slice(RAISE_PREFIX[kind]!.length));
      return site === undefined ? ref : String(this.unit.errors.message(ref));
    };
    const type = site === undefined ? "ptr" : "i32";
    let msg = operand(typeof message === "string" ? message : TYPE_MISMATCH);
    if (typeof message !== "string") {
      // Only inspect the offending value on the exceptional edge.
      const missing = this.assign(`icmp eq ${this.codec.word} ${message.boxed}, ${this.codec.undef}`);
      msg = this.assign(`select i1 ${missing}, ${type} ${operand(message.ifUndefined)}, ${type} ${msg}`);
    }
    if (site === undefined) {
      this.line(`call void ${this.unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"])}(ptr %iso, i32 ${kind}, ptr ${msg}) cold`);
    } else {
      const helper = this.unit.useExternFn(CG_RAISE_AT, "void", ["ptr", "i32", "ptr", "i32", "i32"]);
      this.line(`call void ${helper}(ptr %iso, i32 ${kind}, ptr ${this.unit.errors.table}, i32 ${msg}, i32 ${site}) cold`);
    }
    this.gotoExc();
  }

  /** Throws TypeError (or the given error) when the condition is false. */
  guard(ok: string, kind = RAISE_TYPE_ERROR, message: GuardMessage = TYPE_MISMATCH): void {
    const pass = this.newLabel("chk");
    const fail = this.newLabel("err");
    this.line(`br i1 ${ok}, label %${pass}, label %${fail}`);
    this.startLabel(fail);
    this.raise(kind, message);
    this.startLabel(pass);
  }

  /** A zero aggregate supplies the false flag without another insertvalue. */
  returnDirect(rep: number, value: string): void {
    const ret = this.codec.llRetType(rep);
    if (rep === REP_VOID) this.line(`ret ${ret} false`);
    else if (rep === REP_VALUE || rep === REP_REF) this.line(`ret ${ret} ${value}`);
    else {
      const pair = this.assign(`insertvalue ${ret} zeroinitializer, ${this.codec.llType(rep)} ${value}, 0`);
      this.line(`ret ${ret} ${pair}`);
    }
  }

  /** Property and array write helpers report an i32 status. */
  checkStatus(status: string): void {
    const failed = this.assign(`icmp ne i32 ${status}, ${STATUS_OK}`);
    this.branchExc(failed);
  }

  /** Direct calls enter the current handler before any use of a failed payload. */
  checkedResult(raw: string, rep: number): string {
    if (rep === REP_VOID) {
      this.branchExc(raw);
      return "";
    }
    const ret = this.codec.llRetType(rep);
    if (rep === REP_VALUE || rep === REP_REF) {
      this.branchExc(this.assign(`icmp eq ${ret} ${raw}, ${this.codec.exceptionResult(rep)}`));
      return raw;
    }
    this.branchExc(this.assign(`extractvalue ${ret} ${raw}, 1`));
    return this.assign(`extractvalue ${ret} ${raw}, 0`);
  }

  /**
   * Float division `a / d` (`T` is double or float). LLVM 23 InstCombine has a bug: with a dividend provably 0 and a divisor from
   * sitofp / uitofp, `fmul C, (fdiv 0, d)` is inferred not NaN and `fdiv 0, d` folds to ±0, but JS gives NaN for d = 0. Pure IR
   * (freeze, bitcast, llvm.arithmetic.fence) is all seen through, so a non-constant divisor first passes through an empty inline assembly (same value, the optimizer only loses
   * its origin). The constraint "r" is legal on AArch64 and x86-64 (two more register moves; a float register constraint would need the emitter to know the target, not worth it in dev).
   * Constant divisors are written as literals (so LLVM can turn x / 2 into x * 0.5). Regression: tests/trace/own/llvm-fdiv-zero-sitofp.ts.
   */
  fdiv(T: string, a: string, d: string): string {
    const dv = this.fdivDivisor(T, d);
    return this.assign(`fdiv ${T} ${a}, ${dv}`);
  }

  // LLVM spells float literals using the exact widened binary64 encoding.
  numberHex(lo: number, hi: number): string {
    if (JS_FLOAT[this.codec.width] === "f64") return f64Hex(lo, hi);
    const bits = splitF64(Math.fround(joinF64(lo, hi)));
    return f64Hex(bits.lo, bits.hi);
  }

  floatCast(value: string, from: string, to: string): string {
    if (from === to) return value;
    return this.assign(`${from === "float" ? "fpext" : "fptrunc"} ${from} ${value} to ${to}`);
  }

  /**
   * Below 2^63 in magnitude, truncating to i64 and taking the low word implements ToInt32.
   * The unordered-or-large edge decodes the low word from the significand. NaNs and infinities
   * have an exponent large enough to yield zero. The phi ignores the fast edge's poison there.
   */
  toInt32(d: string, type: string = this.codec.numberType): string {
    // All finite f32s of magnitude >= 2^55 are multiples of 2^32.
    if (type === "float") {
      const wide = this.assign(`fptosi float ${d} to i64`);
      const lo = this.assign(`trunc i64 ${wide} to i32`);
      const abs = this.assign(`call float ${this.unit.useExternFn("llvm.fabs.f32", "float", ["float"])}(float ${d})`);
      const small = this.assign(`fcmp olt float ${abs}, 0x4360000000000000`);
      return this.assign(`select i1 ${small}, i32 ${lo}, i32 0`);
    }
    const t = (): string => this.tmp();
    const [integer, lo, abs, big, bits, e, ex, sh, m, m2, ok, shc, v, vt, vz, neg, vn, vb, r] =
      [t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t()];
    const from = this.curLabel;
    const huge = this.newLabel("i32huge");
    const join = this.newLabel("i32join");
    this.line(`${integer} = fptosi double ${d} to i64`);
    this.line(`${lo} = trunc i64 ${integer} to i32`);
    this.line(`${abs} = call double ${this.unit.useExternFn("llvm.fabs.f64", "double", ["double"])}(double ${d})`);
    this.line(`${big} = fcmp uge double ${abs}, 9.2233720368547758e18`);
    this.enterIf(big, huge, join);
    this.line(`${bits} = bitcast double ${d} to i64`);
    this.line(`${e} = lshr i64 ${bits}, 52`);
    this.line(`${ex} = and i64 ${e}, 2047`);
    this.line(`${sh} = sub i64 ${ex}, 1075`);
    this.line(`${m} = and i64 ${bits}, 4503599627370495`);
    this.line(`${m2} = or i64 ${m}, 4503599627370496`);
    this.line(`${ok} = icmp ult i64 ${sh}, 32`);
    this.line(`${shc} = and i64 ${sh}, 31`);
    this.line(`${v} = shl i64 ${m2}, ${shc}`);
    this.line(`${vt} = trunc i64 ${v} to i32`);
    this.line(`${vz} = select i1 ${ok}, i32 ${vt}, i32 0`);
    this.line(`${neg} = icmp slt i64 ${bits}, ${i64Lit(0n)}`);
    this.line(`${vn} = sub i32 0, ${vz}`);
    this.line(`${vb} = select i1 ${neg}, i32 ${vn}, i32 ${vz}`);
    this.continueAt(join);
    this.line(`${r} = phi i32 [ ${lo}, %${from} ], [ ${vb}, %${huge} ]`);
    return r;
  }

  /**
   * Increments the count, inline (as retain in runtime gc/count.rs: ref_count of a heap object that is not HF_STATIC, saturating at IMMORTAL_COUNT).
   */
  retain(v: string, lowerOnly = false): void {
    this.ifHeapRef(v, lowerOnly, () => {
      const { p, live } = this.countable(v);
      const [c, up, n] = [this.tmp(), this.tmp(), this.tmp()];
      const inc = this.newLabel("rcinc");
      const done = this.newLabel("rcincdone");
      this.enterIf(live, inc, done);
      this.line(`${c} = load i32, ptr ${p}, align 4, ${TBAA_SLOT}`);
      this.line(`${up} = add i32 ${c}, 1`);
      this.line(`${n} = sub i32 ${up}, ${this.pinned(c)}`);
      this.line(`store i32 ${n}, ptr ${p}, align 4, ${TBAA_SLOT}`);
      this.continueAt(done);
    });
  }

  /**
   * Decrements the count, inline; the decrement that reaches 0 (count was 1) goes to lithrt_gc_release (which decrements and registers in the ZCT, and errors if the count was 0); others decrement in place,
   * and a count at IMMORTAL_COUNT no longer changes.
   */
  release(v: string, lowerOnly = false): void {
    this.ifHeapRef(v, lowerOnly, () => {
      const { p, live } = this.countable(v);
      const [c, last, down, n] = [this.tmp(), this.tmp(), this.tmp(), this.tmp()];
      const dec = this.newLabel("rcdec");
      const slow = this.newLabel("rcdecslow");
      const fast = this.newLabel("rcdecfast");
      const done = this.newLabel("rcdecdone");
      this.enterIf(live, dec, done);
      this.line(`${c} = load i32, ptr ${p}, align 4, ${TBAA_SLOT}`);
      this.line(`${last} = icmp ule i32 ${c}, 1`);
      this.enterIf(last, slow, fast);
      this.line(`call void ${this.unit.useRt("lithrt_gc_release")}(ptr %iso, ${this.codec.word} ${v})`);
      this.line(`br label %${done}`);
      this.startLabel(fast);
      this.line(`${down} = sub i32 ${c}, 1`);
      this.line(`${n} = add i32 ${down}, ${this.pinned(c)}`);
      this.line(`store i32 ${n}, ptr ${p}, align 4, ${TBAA_SLOT}`);
      this.continueAt(done);
    });
  }

  /** 1 if the count reached IMMORTAL_COUNT (pinned forever), else 0: a count never exceeds it, so it is that bit. */
  private pinned(count: string): string {
    return this.assign(`lshr i32 ${count}, ${Math.log2(IMMORTAL_COUNT)}`);
  }

  /** The count slot of heap pointer v (first word of the header) and whether it needs counting (not HF_STATIC). */
  private countable(v: string): { readonly p: string; readonly live: string } {
    const p = this.assign(`inttoptr ${this.codec.word} ${v} to ptr`);
    const st = this.assign(`and i32 ${this.typeFlags(p)}, ${HF_STATIC}`);
    const live = this.assign(`icmp eq i32 ${st}, 0`);
    return { p, live };
  }

  private ifHeapRef(v: string, lowerOnly: boolean, body: () => void): void {
    const yes = this.newLabel("rc");
    const done = this.newLabel("rcdone");
    const ref = this.codec.isHeap(this, v, lowerOnly);
    this.enterIf(ref, yes, done);
    body();
    this.continueAt(done);
  }

  /** Passes the divisor of `fdiv` through the barrier (see fdiv); constants are returned as is. */
  fdivDivisor(T: string, d: string): string {
    if (!d.startsWith("%")) return d;
    return this.assign(`call ${T} asm "", "=r,0"(${T} ${d})`);
  }

  anyOf(tests: string[]): string {
    return tests.length === 0 ? "false" : tests.reduce((a, b) => {
      return this.assign(`or i1 ${a}, ${b}`);
    });
  }

  typeIdIn(tid: string, lo: number, hi?: number): string {
    const result = this.tmp();
    if (hi === undefined) this.line(`${result} = icmp eq i32 ${tid}, ${lo}`);
    else {
      const delta = this.assign(`sub i32 ${tid}, ${lo}`);
      this.line(`${result} = icmp ule i32 ${delta}, ${hi - lo}`);
    }
    return result;
  }

  // Structural types such as { length: number } admit strings, unlike object.
  emitIsJsObjectHeader(tid: string, structural: boolean): string {
    const excluded = this.codec.boxedPrimitives.map(id => this.typeIdIn(tid, id));
    if (!structural) excluded.push(this.typeIdIn(tid, TYPE_ASCII_STRING, TYPE_UTF8_STRING));
    return this.assign(`xor i1 ${this.anyOf(excluded)}, true`);
  }

  canonicalNumberBits(text: string): string {
    const nan = this.tmp();
    const bits = this.tmp();
    const canon = this.tmp();
    this.line(`${nan} = fcmp uno double ${text}, 0.0`);
    this.line(`${bits} = bitcast double ${text} to i64`);
    this.line(`${canon} = select i1 ${nan}, i64 ${i64Lit(CANONICAL_NAN)}, i64 ${bits}`);
    return canon;
  }

  box(text: string, from: number): string {
    if (this.codec.narrow) {
      if (from === REP_F32 || from === REP_F64) return this.codec.boxFloat32(this, text);
      if (from === REP_I32) return this.codec.boxInt32(this, text);
      if (from === REP_U32) return this.codec.boxUint32(this, text);
    }
    if (from === REP_F64) {
      return emitBoxF64(() => this.tmp(), (ir) => this.line(ir), text);
    }
    const out = this.tmp();
    if (from === REP_BOOL) {
      this.line(`${out} = select i1 ${text}, ${this.codec.word} ${this.codec.yes}, ${this.codec.word} ${this.codec.no}`);
    } else if (from === REP_REF) {
      this.line(`${out} = ptrtoint ptr ${text} to ${this.codec.word}`);
    } else if (from === REP_I64) {
      return this.boxSlot(text, "i64");
    } else if (from === REP_I32 || from === REP_U32 || from === REP_F32) {
      // Machine types in a Value slot: i32 / u32 / f32 are subsets of number and stored as numbers
      const conv = from === REP_F32 ? "fpext float" : from === REP_U32 ? "uitofp i32" : "sitofp i32";
      const d = this.assign(`${conv} ${text} to double`);
      return this.box(d, REP_F64);
    } else {
      throw new Error(`cannot box rep ${from}`);
    }
    return out;
  }

  /**
   * 64-bit integers / runtime handles do not go through double: they are boxed in a scalar box (TYPE_BOXED_I64 unless ll is i32), and === compares the box payload.
   * A handle is an address and is stored in the slot as `ptr`, without ptrtoint. The runtime reads 8 bytes of a TYPE_BOXED_I64 on every target,
   * so on 32 bits the handle is zero-extended to them.
   */
  boxSlot(text: string, ll: "i32" | "i64" | "ptr", cleanup?: string): string {
    const slots = slotWords(this.codec, ll === "i32" ? REP_I32 : REP_I64);
    const type = ll === "i32" ? TYPE_BOXED_I32 : TYPE_BOXED_I64;
    if (ll === "ptr" && this.codec.word === "i32") {
      const wide = this.tmp();
      this.line(`${wide} = ptrtoint ptr ${text} to i64`);
      [text, ll] = [wide, "i64"];
    }
    const [p, slot, out] = [this.tmp(), this.tmp(), this.tmp()];
    this.allocChecked(p, `call ptr ${this.unit.useRt("lithrt_gc_alloc")}(ptr %iso, i32 ${type}, i32 ${slots}, i32 ${BIRTH_REGISTER_ZCT})`, cleanup);
    this.line(`${slot} = getelementptr inbounds i8, ptr ${p}, i64 ${OFF_BOX_VALUE}`);
    this.line(`store ${ll} ${text}, ptr ${slot}, align ${ll === "i64" ? 8 : this.codec.align}`);
    this.line(`${out} = ptrtoint ptr ${p} to ${this.codec.word}`);
    return out;
  }
}

/** IEEE 754 NaN-boxing of a 64-bit-target Value (shared by ordinary function emission and FFI callback trampolines). */
export function emitBoxF64(tmp: () => string, line: (ir: string) => void, text: string): string {
  const [nan, bits, canon, out] = [tmp(), tmp(), tmp(), tmp()];
  line(`${nan} = fcmp uno double ${text}, 0.0`);
  line(`${bits} = bitcast double ${text} to i64`);
  line(`${canon} = select i1 ${nan}, i64 ${i64Lit(CANONICAL_NAN)}, i64 ${bits}`);
  // nuw: the bit pattern after canonicalization is at most 0xFFF0... (-∞), so adding DOUBLE_OFFSET does not wrap; LLVM then folds the following "number only if ≥ DOUBLE_OFFSET" unbox check
  // and subtraction away (the box / unbox round trip of a `number | undefined` return value under `!` at the caller leaves only NaN canonicalization after inlining)
  line(`${out} = add nuw i64 ${canon}, ${i64Lit(DOUBLE_OFFSET)}`);
  return out;
}
