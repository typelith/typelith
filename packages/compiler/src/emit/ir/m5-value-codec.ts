// The archive chooses the value representation. Fixed i64s (PortId, bigint
// limbs, etc.) never go through this codec.
import { ABI32, F32_CANONICAL_NAN, VAL32_TAG_MASK, VAL32_SMI_TAG, VAL32_FLOAT_TAG, VAL32_SMI_SHIFT, DOUBLE_OFFSET, HEAP_REF_MIN, LL_ARRAY_OBJECT, LL_BYTES_OBJECT, LL_INSPECT_FRAME, LL_INSPECT_FUNCTION, LL_MEMBER_INFO, OFF_BYTES_LENGTH, OFF_INSPECT_FRAME_COROUTINE, OFF_INSPECT_FRAME_DETAIL, OFF_INSPECT_FRAME_FUNCTION, OFF_INSPECT_FRAME_SITE, OFF_INSPECT_TOP, OFF_CLOSURE_EXT, OFF_CLOSURE_SLOTS, OFF_ISOLATE_HEAP, OFF_ISOLATE_IMAGES, OFF_ISOLATE_STACK_LIMIT, TYPE_BIGINT, TYPE_BOXED_I32, TYPE_BOXED_I64, TYPE_ASCII_STRING, TYPE_UTF16_STRING, TYPE_UTF8_STRING, VAL_EXCEPTION, VAL_FALSE, VAL_HOLE, VAL_TRUE, VAL_UNDEFINED } from "./m5-abi.gen.ts";
import type { DirectSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_NAMES, REP_REF, REP_U32, REP_VALUE, REP_VOID } from "../../mir/ir/ops.ts";
import { i64Lit, type CodeGen } from "../functions/m5-codegen.ts";

/**
 * The object / isolate layout facts whose value depends on the word width (ABI32 for 32-bit archives). Fixed-width
 * fields (REP_I64, C ABI types, bigint limbs, float bits) are not here: they are the same on every target.
 */
export interface WordLayout {
  readonly OFF_CLOSURE_SLOTS: number;
  readonly OFF_CLOSURE_EXT: number;
  readonly OFF_BYTES_LENGTH: number;
  readonly OFF_ISOLATE_HEAP: number;
  readonly OFF_ISOLATE_IMAGES: number;
  readonly OFF_ISOLATE_STACK_LIMIT: number;
  readonly LL_ARRAY_OBJECT: string;
  readonly LL_BYTES_OBJECT: string;
  readonly LL_MEMBER_INFO: string;
  readonly LL_INSPECT_FUNCTION: string;
  readonly LL_INSPECT_FRAME: string;
  readonly OFF_INSPECT_FRAME_FUNCTION: number;
  readonly OFF_INSPECT_FRAME_COROUTINE: number;
  readonly OFF_INSPECT_FRAME_DETAIL: number;
  readonly OFF_INSPECT_FRAME_SITE: number;
  readonly OFF_INSPECT_TOP: number;
}

const WIDE: WordLayout = {
  OFF_CLOSURE_SLOTS, OFF_CLOSURE_EXT, OFF_BYTES_LENGTH, OFF_ISOLATE_HEAP, OFF_ISOLATE_IMAGES, OFF_ISOLATE_STACK_LIMIT,
  LL_ARRAY_OBJECT, LL_BYTES_OBJECT, LL_MEMBER_INFO, LL_INSPECT_FUNCTION, LL_INSPECT_FRAME,
  OFF_INSPECT_FRAME_FUNCTION, OFF_INSPECT_FRAME_COROUTINE, OFF_INSPECT_FRAME_DETAIL, OFF_INSPECT_FRAME_SITE, OFF_INSPECT_TOP,
};

export class ValueCodec {
  readonly width: 32 | 64;
  readonly layout: WordLayout;
  readonly narrow: boolean;
  readonly boxedPrimitives: readonly number[];
  readonly primitiveHeaders: readonly number[];
  readonly heapAddress: string;
  readonly numberType: string;
  readonly floatSuffix: string;
  readonly word: string;
  readonly align: number;
  readonly exception: string;
  readonly hole: string;
  readonly undef: string;
  readonly yes: string;
  readonly no: string;

  constructor(width: 32 | 64) {
    this.width = width;
    this.narrow = width === 32;
    this.layout = this.narrow ? ABI32 : WIDE;
    this.boxedPrimitives = [TYPE_BIGINT, TYPE_BOXED_I64, ...(this.narrow ? [TYPE_BOXED_I32] : [])];
    this.primitiveHeaders = [TYPE_ASCII_STRING, TYPE_UTF16_STRING, TYPE_UTF8_STRING, ...this.boxedPrimitives];
    this.word = this.narrow ? "i32" : "i64";
    this.heapAddress = `getelementptr inbounds i8, ptr %iso, ${this.word} ${this.layout.OFF_ISOLATE_HEAP}`;
    this.numberType = this.narrow ? "float" : "double";
    this.floatSuffix = this.narrow ? "f32" : "f64";
    this.align = width / 8;
    this.exception = this.narrow ? String(ABI32.VAL_EXCEPTION) : String(VAL_EXCEPTION);
    this.hole = this.narrow ? String(ABI32.VAL_HOLE) : String(VAL_HOLE);
    this.undef = this.narrow ? String(ABI32.VAL_UNDEFINED) : String(VAL_UNDEFINED);
    this.yes = this.narrow ? String(ABI32.VAL_TRUE) : String(VAL_TRUE);
    this.no = this.narrow ? String(ABI32.VAL_FALSE) : String(VAL_FALSE);
  }

  llType(rep: number): string {
    switch (rep) {
      case REP_F64: return this.numberType;
      case REP_BOOL: return "i1";
      case REP_REF: return "ptr";
      case REP_VALUE: return this.word;
      case REP_I32: case REP_U32: return "i32";
      case REP_I64: return "i64";
      case REP_F32: return "float";
      default: throw new Error(`no LLVM type for rep ${REP_NAMES[rep] ?? rep}`);
    }
  }

  /** Direct bodies can fail even at their entry stack check. C Status is a separate ABI. */
  llRetType(rep: number): string {
    if (rep === REP_VOID) return "i1";
    const type = this.llType(rep);
    return rep === REP_VALUE || rep === REP_REF ? type : `{ ${type}, i1 }`;
  }

  exceptionResult(rep: number): string {
    if (rep === REP_VOID) return "true";
    if (rep === REP_VALUE) return this.exception;
    if (rep === REP_REF) return "null";
    return `{ ${this.llType(rep)} zeroinitializer, i1 true }`;
  }

  directDecl(sig: DirectSig): { readonly ret: string; readonly params: string[] } {
    return { ret: this.llRetType(sig.ret), params: ["ptr", ...sig.params.map(rep => this.llType(rep))] };
  }

  nullish(cg: CodeGen, v: string): string {
    if (!this.narrow) return `icmp ule i64 ${v}, ${this.undef}`;
    const mask = cg.assign(`and i32 ${v}, ${~ABI32.VAL_UNDEFINED}`);
    return `icmp eq i32 ${mask}, 0`;
  }

  isHeap(cg: CodeGen, v: string, lowerOnly = false): string {
    const lo = cg.tmp(), hi = cg.tmp(), ref = cg.tmp();
    cg.line(`${lo} = icmp uge ${this.word} ${v}, ${HEAP_REF_MIN}`);
    if (this.narrow) {
      const tag = cg.assign(`and i32 ${v}, ${VAL32_TAG_MASK}`);
      cg.line(`${hi} = icmp eq i32 ${tag}, 0`);
    } else if (lowerOnly) return lo;
    else cg.line(`${hi} = icmp ult i64 ${v}, ${i64Lit(DOUBLE_OFFSET)}`);
    cg.line(`${ref} = and i1 ${lo}, ${hi}`);
    return ref;
  }

  boxFloat32(cg: CodeGen, f: string): string {
    const nan = cg.assign(`fcmp uno float ${f}, 0.0`);
    const bits = cg.assign(`bitcast float ${f} to i32`);
    const canon = cg.assign(`select i1 ${nan}, i32 ${F32_CANONICAL_NAN}, i32 ${bits}`);
    return cg.assign(`or i32 ${canon}, ${VAL32_FLOAT_TAG}`);
  }

  boxInt32(cg: CodeGen, text: string): string {
    const shifted = cg.tmp(), restored = cg.tmp(), fits = cg.tmp(), tagged = cg.tmp();
    const start = cg.curLabel, slow = cg.newLabel("box.i32"), done = cg.newLabel("box.done");
    cg.line(`${shifted} = shl i32 ${text}, ${VAL32_SMI_SHIFT}`);
    cg.line(`${restored} = ashr i32 ${shifted}, ${VAL32_SMI_SHIFT}`);
    cg.line(`${fits} = icmp eq i32 ${restored}, ${text}`);
    cg.line(`${tagged} = or i32 ${shifted}, ${VAL32_SMI_TAG}`);
    cg.line(`br i1 ${fits}, label %${done}, label %${slow}`);
    cg.startLabel(slow);
    const box = cg.boxSlot(text, "i32"), exit = cg.curLabel, out = cg.tmp();
    cg.continueAt(done);
    cg.line(`${out} = phi i32 [ ${tagged}, %${start} ], [ ${box}, %${exit} ]`);
    return out;
  }

  boxUint32(cg: CodeGen, text: string): string {
    const fitsSmi = cg.tmp(), shifted = cg.tmp(), tagged = cg.tmp(), fitsI32 = cg.tmp(), f = cg.tmp();
    const start = cg.curLabel, checkI32 = cg.newLabel("box.u32.mid"), allocI32 = cg.newLabel("box.u32.i32"), asF32 = cg.newLabel("box.u32.f32"), done = cg.newLabel("box.u32.done");
    cg.line(`${fitsSmi} = icmp ult i32 ${text}, ${1 << (31 - VAL32_SMI_SHIFT)}`);
    cg.line(`${shifted} = shl i32 ${text}, ${VAL32_SMI_SHIFT}`);
    cg.line(`${tagged} = or i32 ${shifted}, ${VAL32_SMI_TAG}`);
    cg.line(`br i1 ${fitsSmi}, label %${done}, label %${checkI32}`);
    cg.startLabel(checkI32);
    cg.line(`${fitsI32} = icmp sge i32 ${text}, 0`);
    cg.line(`br i1 ${fitsI32}, label %${allocI32}, label %${asF32}`);
    cg.startLabel(allocI32);
    const box = cg.boxSlot(text, "i32"), boxExit = cg.curLabel;
    cg.line(`br label %${done}`);
    cg.startLabel(asF32);
    cg.line(`${f} = uitofp i32 ${text} to float`);
    const flt = this.boxFloat32(cg, f), fltExit = cg.curLabel, out = cg.tmp();
    cg.continueAt(done);
    cg.line(`${out} = phi i32 [ ${tagged}, %${start} ], [ ${box}, %${boxExit} ], [ ${flt}, %${fltExit} ]`);
    return out;
  }

  // The guard has already excluded specials and non-numeric heap objects.
  unboxNumber32(cg: CodeGen, v: string, rep: number): string {
    const bits = cg.assign(`and i32 ${v}, ${~VAL32_FLOAT_TAG}`);
    const f = cg.assign(`bitcast i32 ${bits} to float`);
    const low = cg.assign(`and i32 ${v}, ${VAL32_FLOAT_TAG}`);
    const isFloat = cg.assign(`icmp ne i32 ${low}, 0`);
    const tag = cg.tmp(), isBox = cg.tmp(), smi = cg.tmp();
    const start = cg.curLabel, slow = cg.newLabel("unbox.i32"), done = cg.newLabel("unbox.done");
    cg.line(`${tag} = and i32 ${v}, ${VAL32_TAG_MASK}`);
    cg.line(`${isBox} = icmp eq i32 ${tag}, 0`);
    cg.line(`${smi} = ashr i32 ${v}, ${VAL32_SMI_SHIFT}`);
    cg.enterIf(isBox, slow, done);
    const p = cg.tmp(), slot = cg.tmp(), payload = cg.tmp(), n = cg.tmp();
    cg.line(`${p} = inttoptr i32 ${v} to ptr`);
    cg.line(`${slot} = getelementptr inbounds i8, ptr ${p}, i32 ${ABI32.OFF_BOX_VALUE}`);
    cg.line(`${payload} = load i32, ptr ${slot}, align 4`);
    cg.continueAt(done);
    cg.line(`${n} = phi i32 [ ${smi}, %${start} ], [ ${payload}, %${slow} ]`);
    const converted = cg.tmp(), result = cg.tmp();
    if (rep === REP_I32) {
      const sat = cg.unit.useExternFn("llvm.fptosi.sat.i32.f32", "i32", ["float"]);
      cg.line(`${converted} = call i32 ${sat}(float ${f})`);
      cg.line(`${result} = select i1 ${isFloat}, i32 ${converted}, i32 ${n}`);
    } else if (rep === REP_U32) {
      const sat = cg.unit.useExternFn("llvm.fptoui.sat.i32.f32", "i32", ["float"]);
      const neg = cg.assign(`icmp slt i32 ${n}, 0`);
      const clamped = cg.assign(`select i1 ${neg}, i32 0, i32 ${n}`);
      cg.line(`${converted} = call i32 ${sat}(float ${f})`);
      cg.line(`${result} = select i1 ${isFloat}, i32 ${converted}, i32 ${clamped}`);
    } else {
      cg.line(`${converted} = sitofp i32 ${n} to float`);
      cg.line(`${result} = select i1 ${isFloat}, float ${f}, float ${converted}`);
    }
    return result;
  }

  /** Unboxes a checked JS number directly to `double` without losing 32-bit integer precision on `Val32`. */
  unboxNumberAsDouble(cg: CodeGen, v: string): string {
    if (!this.narrow) return cg.unboxNumber(v);
    const bits = cg.assign(`and i32 ${v}, ${~VAL32_FLOAT_TAG}`);
    const f = cg.assign(`bitcast i32 ${bits} to float`);
    const fd = cg.assign(`fpext float ${f} to double`);
    const low = cg.assign(`and i32 ${v}, ${VAL32_FLOAT_TAG}`);
    const isFloat = cg.assign(`icmp ne i32 ${low}, 0`);
    const tag = cg.tmp(), isBox = cg.tmp(), smi = cg.tmp();
    const start = cg.curLabel, slow = cg.newLabel("unbox.f64.i32"), done = cg.newLabel("unbox.f64.done");
    cg.line(`${tag} = and i32 ${v}, ${VAL32_TAG_MASK}`);
    cg.line(`${isBox} = icmp eq i32 ${tag}, 0`);
    cg.line(`${smi} = ashr i32 ${v}, ${VAL32_SMI_SHIFT}`);
    cg.enterIf(isBox, slow, done);
    const p = cg.tmp(), slot = cg.tmp(), payload = cg.tmp(), n = cg.tmp();
    cg.line(`${p} = inttoptr i32 ${v} to ptr`);
    cg.line(`${slot} = getelementptr inbounds i8, ptr ${p}, i32 ${ABI32.OFF_BOX_VALUE}`);
    cg.line(`${payload} = load i32, ptr ${slot}, align 4`);
    cg.continueAt(done);
    cg.line(`${n} = phi i32 [ ${smi}, %${start} ], [ ${payload}, %${slow} ]`);
    const nd = cg.assign(`sitofp i32 ${n} to double`);
    return cg.assign(`select i1 ${isFloat}, double ${fd}, double ${nd}`);
  }
}

const val32 = new ValueCodec(32);
const val64 = new ValueCodec(64);

export function valueCodec(width: 32 | 64 | undefined): ValueCodec {
  return width === 32 ? val32 : val64;
}
