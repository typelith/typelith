import { byteLoop } from "./m5-byte-loop.ts";
import { numberArrayLoop } from "./m5-array-loop.ts";
import { slotWords, slotLayout } from "../objects/m5-slot-layout.ts";
import { OPEN_RECEIVERS, type ProvenReceiverDemand } from "../../hir/types/receiver-demand.ts";
import { receiverOf } from "../../mir/legalization/m4-references.ts";
import { fieldGuard, instanceTest } from "../hot-reload/m5-hot-layout.ts";
import { CLOSURE_PREFIX_SLOTS, F32_CANONICAL_NAN, INSPECT_COROUTINE, INSPECT_STATEMENTS, INSPECT_TSX, STACK_SENTINEL, STATUS_OK } from "../ir/m5-abi.gen.ts";
import { guardObjectWrite, objectValueSlot } from "../objects/m5-object-slot.ts";
// The function part of pass 19 `m5-emit-ll`: one MIRᵢ function -> LLVM IR text.
// Pure translation: representations and conversions are fixed by M4. The direct entry has `ptr noalias nonnull %iso` first, and closures with a captured environment `ptr nonnull %env` second.
// Exceptions are passed explicitly, without invoke / landingpad: after a throwing operation the exception result is checked and failure jumps to the current block's exception target: outside a try the
// function's single `exc` block (returns the exception result), inside a try the landing block `lp<handler>` shared by the handler (reads and clears the pending exception and jumps to the
// handler with the exception value as the phi argument of its single block parameter). Adapter entries are in m5-thunks.ts, dispatch tables by property name / selector in m5-tables.ts.

import type { MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { FK_CTOR, FK_INIT, FK_METHOD, FK_NORMAL, type Edge } from "../../mir/ir/body.ts";
import { computeCfg, computeUseCounts } from "../../mir/analysis/derived.ts";
import { classSlotReps, deletableField, hiddenField } from "../../mir/ir/object-layout.ts";
import { fieldGuardBeforeRetain } from "../../mir/legalization/drc-plan.gen.ts";
import { stackInitValue } from "../../mir/verification/mir-cert-verify.gen.ts";
import { instTables, narrowFieldOracle } from "../../mir/verification/verify.ts";
import { shapeSlot } from "../../mir/legalization/m4-lower-open-poly.ts";
import { arrayElementRep, arrayStorage, boxRep, calleeSig, runtimeCall, isMachineRep, localRep, type DirectSig } from "../../mir/legalization/m4-legalize-rep.ts";
import {
  FIELD_RUNTIME, STACK_SHAPE, shapeBase, BIRTH_REGISTER_ZCT, CALLC_SPREAD, CALLC_THIS, SEND_SPREAD, F_CALLEE_PROVEN, F_CHECKED, F_PROVEN, F_SAT53, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_ARR_SET, OP_BOOL_NOT, OP_BOX_GET, OP_BOX_NEW, OP_BOX_SET,
  OP_ALLOC_STACK, OP_CALL, OP_CALL_CLOSURE, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_CONST_BOOL, OP_CONST_I32, OP_CONST_NULL,
  OP_CONST_NUM, OP_CONST_STR, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_CONVERT_COERCE, OP_CONVERT_WIDEN, OP_CORO_LOAD, OP_CORO_SAVE, OP_ENV_GET, OP_ENV_SET,
  OP_FIELD_GET, OP_FIELD_SET, OP_GET_TABLE, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_HAS_TABLE, OP_INSTANCEOF, OP_INSTANCEOF_VALUE, OP_INTRINSIC,
  OP_LOCAL_GET, OP_LOCAL_SET, OP_NULLISH_TEST, OP_NUM_BINOP, OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_NUM_UNOP,
  OP_OBJ_NEW, OP_RC_DEC, OP_RC_INC, OP_REP_BOX, OP_REP_CONV, OP_REP_UNBOX, OP_SEND_TABLE, OP_SET_TABLE, OP_STR_CMP, OP_STR_CONCAT,
  OP_DBG_SAFEPOINT, OP_STR_JOIN, OP_STRICT_EQ, OP_TDZ_CHECK, OP_TDZ_MARK, OP_TRUTHY, OP_TYPEOF, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_U32, REP_VALUE,
  REP_VOID, T_BR, T_JUMP, T_RETURN, T_SWITCH, T_THROW, T_UNREACHABLE, VK_BLOCK_PARAM, VK_INST, VK_PARAM, opInfo,
} from "../../mir/ir/ops.ts";
import {
  BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_DIV, BOP_EQ, BOP_EXP, BOP_GE, BOP_GT, BOP_LE, BOP_LT, BOP_MOD,
  BOP_MUL, BOP_NE, BOP_SHL, BOP_SHR, BOP_SUB, BOP_USHR, UOP_BIT_NOT, UOP_NEG, UOP_POS,
} from "../../hir/schema.ts";
import { TY_ARRAY, TY_BOX, TY_CLASS, TY_FUNC, TY_NEVER, TY_OBJECT, TY_OBJECT_KW, TY_TUPLE } from "../../hir/types/types.ts";
import type { ProgramView } from "../../mir/ir/program-view.ts";
import { CLS_STRING, isPureCallableGuard, classCtorOf, classOf, funcSigOf } from "../../mir/ir/type-class.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import {
  ASCII_STRING_BYTES_FIELD, LL_ASCII_STRING, TYPE_ASCII_STRING, DOUBLE_OFFSET, HEAP_REF_MIN, HF_STATIC, OFF_ARRAY_LENGTH, OFF_BOX_VALUE, OFF_CLOSURE_CODE,
  OFF_SLOTS, OFF_TYPE_AND_FLAGS, TYPE_ID_MASK, HF_SHARED_ASCII, TYPE_CAPTURED_SCALAR, TYPE_CAPTURED_VALUE, TYPE_NUMBER_ARRAY,
  TYPE_VALUE_ARRAY, VAL_NULL, VAL_TRUE,
} from "../ir/m5-abi.gen.ts";
import { i64Lit, CodeGen, TBAA_ELEMS, TBAA_SLOT, TYPE_MISMATCH_REASON, f64Hex } from "./m5-codegen.ts";
import { inspectEntry } from "../hot-reload/m5-hot-entries.ts";
import { makeDefKey, makeModuleKey, splitDefKey, type DefKey } from "../../hir/ids.ts";
import { CORO_STEP_SUFFIX } from "../../mir/lowering/m1-lower-coro.ts";
import { DebugInfo, NO_SITE, withLocation, type DebugParam } from "../debug/m5-debug.ts";
import { emitIntrinsic } from "../ir/m5-registry.ts";
import { RT_BINDINGS_MODULE, emitRtCall } from "../runtime/m5-rt-bindings.ts";
import { argumentType, atomsOf, emptyAtoms, emitAtomsCheck, emitTypeCheckAndUnbox, unboxTo } from "./m5-type-check.ts";
import { loadNativeField, type NativeBindings } from "../runtime/m5-native-app.ts";
import { emitFlatArgv, emitStackRestore } from "./m5-argv.ts";
import {
  CG_ARRAY_GET, CG_ARRAY_SET, CG_CALL, CG_STACK_EXHAUSTED, CG_TO_NUMBER, CG_TO_STRING, CG_TYPEOF,
  INSTANCEOF_VALUE_FN, llGlobal, sym,
} from "../ir/m5-mangle.ts";
import { RAISE_RANGE_ERROR, RAISE_REFERENCE_ERROR } from "../ir/m5-support.ts";
import { NUM_GOFF, NUM_GOFF_TDZ, NUM_PRE, NUM_PRE_END, NUM_SLOT, NUM_TYID, type UnitBuilder } from "../ir/m5-unit.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

const BINOP: ReadonlyMap<number, string> = new Map([[BOP_ADD, "fadd"], [BOP_SUB, "fsub"], [BOP_MUL, "fmul"]]);
const RELATION: ReadonlyMap<number, string> = new Map([[BOP_LT, "lt"], [BOP_LE, "le"], [BOP_GT, "gt"], [BOP_GE, "ge"]]);
const INT_BINOP: ReadonlyMap<number, string> = new Map([[BOP_ADD, "add nsw"], [BOP_SUB, "sub nsw"], [BOP_MUL, "mul nsw"], [BOP_MOD, "srem"]]);
const BITOP: ReadonlyMap<number, string> = new Map([[BOP_BIT_OR, "or"], [BOP_BIT_XOR, "xor"], [BOP_BIT_AND, "and"], [BOP_SHL, "shl"], [BOP_SHR, "ashr"], [BOP_USHR, "lshr"]]);

/** LLVM parameters of the direct entry (closure functions with an environment take one more, `ptr %env`). */
export function directParams(sig: DirectSig, hasEnv: boolean, cg: CodeGen): string[] {
  return ["ptr", ...(hasEnv ? ["ptr"] : []), ...sig.params.map(rep => cg.codec.llType(rep))];
}

function debugType(rep: number, llvm: string): string {
  return rep === REP_VALUE ? "Value" : rep === REP_REF ? "ref" : llvm;
}

const envFuncDefsCache = new WeakMap<MirInstance["module"], ReadonlyMap<string, MirInstance["func"]>>(); // detour-ok: pure O(1) index over immutable MirModule.funcs

function envFuncDefsOf(view: ProgramView, mod: MirInstance["module"]): ReadonlyMap<string, MirInstance["func"]> {
  let cached = envFuncDefsCache.get(mod);
  if (cached === undefined) {
    const s = new Map<string, MirInstance["func"]>(); // detour-ok: immutable captured function lookup
    for (const f of mod.funcs) {
      if (f.env >= 0) s.set(view.canonical(mod.def(f.defIdx)), f);
    }
    envFuncDefsCache.set(mod, s);
    cached = s;
  }
  return cached;
}

// Inspect the legalized body. Even a source arithmetic expression may have
// acquired throwing checks. Only inline a single, bounded, register-only block.
export function scalarLeaf(view: ProgramView, inst: MirInstance, entries: Map<MirInstance, number[]>): boolean {
  const fn = inst.func, body = fn.body, b = body.entryBlock;
  if (fn.kind !== FK_NORMAL || fn.env >= 0 || fn.hasSelf || fn.coroStep || fn.params.length > 4 ||
      body.blockCount !== 1 || body.termOp(b) !== T_RETURN || body.unwindBlock(b) >= 0) return false;
  const sig = calleeSig(view, inst.defKey, fn);
  if (sig.ret !== REP_F64 || sig.params.some(rep => rep !== REP_F64)) return false;
  const ops = body.instsOf(b);
  entries.set(inst, ops);
  return ops.length <= 12 && ops.every(i => body.op(i) === OP_CONST_NUM ||
    (body.op(i) === OP_NUM_BINOP && BINOP.has(body.subop(i)) && body.valueRep(body.result(i)) === REP_F64));
}

/** The function body emitter. */
export class FuncEmitter {
  readonly cg: CodeGen;
  readonly view: ProgramView;
  readonly inst: MirInstance;
  private readonly sig: DirectSig;
  private readonly aliasText = new Map<number, string>();
  private readonly blockText = new Map<number, string[]>();

  /** Bindings of native app modules (m5-native-app.ts): fields of native classes are read at the manifest offsets. */
  private readonly native: NativeBindings | undefined;

  private readonly inspect: DebugInfo | undefined;
  private maxRoots = 0;

  private readonly pollBoxes = new Set<number>();
  private dwarf: { scope: number; bindings: Map<number, { id: number; type: string }> } | undefined;

  // Loop recognition and emission consume the same frozen instruction lists.
  private readonly instructions = new Map<number, number[]>(); // detour-ok: per-function memo of immutable MIR block lists

  instsOf(block: number): number[] {
    let ops = this.instructions.get(block);
    if (ops === undefined) {
      ops = this.body.instsOf(block);
      this.instructions.set(block, ops);
    }
    return ops;
  }

  constructor(unit: UnitBuilder, view: ProgramView, inst: MirInstance, native?: NativeBindings, sourceBytes?: Uint8Array, entry?: number[]) {
    this.inst = inst;
    if (entry) this.instructions.set(inst.func.body.entryBlock, entry);
    if (view.inspect && unit.dev) this.inspect = unit.debug ?? new DebugInfo(inst.module.moduleKey, inst.module.lineStarts, sourceBytes);
    // Legalization can insert rep.box immediately before a poll. Sink
    // single-use boxes into its cold block, leaving shared MIR values alone.
    if (this.inspect) {
      const body = inst.func.body;
      const uses = computeUseCounts(body);
      for (const b of body.blockOrder()) for (const i of this.instsOf(b)) {
        if (body.op(i) !== OP_DBG_SAFEPOINT) continue;
        for (const operand of body.listOperands(i)) {
          const v = body.resolve(operand);
          if (uses.get(v) === 1 && body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_REP_BOX)
            this.pollBoxes.add(v);
        }
      }
    }
    this.cg = new CodeGen(unit);
    this.view = view;
    this.native = native;
    this.sig = calleeSig(view, inst.defKey, inst.func);
    const b0 = inst.func.body;
    if (inst.func.env >= 0) {
      const env = inst.func.env;
      this.aliasText.set(env < b0.valueCount ? b0.resolve(env) : env, "%env");
    }
    for (let k = 0; k < inst.func.params.length; k++) {
      const p = inst.func.params[k]!;
      this.aliasText.set(p < b0.valueCount ? b0.resolve(p) : p, `%a${k}`);
    }
  }

  ice(what: string): MirIce {
    return new MirIce(this.inst.module.moduleKey, -1, `m5-emit-ll (${this.inst.defKey}): ${what}`);
  }

  get body() { return this.inst.func.body; }

  def(i: number): string { return this.inst.module.def(i); }

  /** LLVM operand text of a value (constants are written as literals). */
  val(v0: number): string {
    const body = this.body;
    const v = body.resolve(v0);
    const alias = this.aliasText.get(v);
    if (alias !== undefined) return alias;
    const kind = body.valueKind(v);
    if (kind === VK_PARAM) return v === this.inst.func.env ? "%env" : `%a${this.inst.func.params.indexOf(v)}`;
    if (kind === VK_INST) {
      const i = body.valueDef(v);
      switch (body.op(i)) {
        case OP_CONST_NUM: return body.valueRep(v) === REP_I64 ? String(joinF64(body.a(i), body.b(i))) : this.cg.numberHex(body.a(i), body.b(i));
        case OP_CONST_BOOL: return body.a(i) !== 0 ? "true" : "false";
        case OP_CONST_NULL: return "0";
        case OP_CONST_UNDEF: return this.cg.codec.undef;
        case OP_CONST_I32: return String(body.a(i));
        case OP_CONST_STR: return this.cg.unit.strConst(this.inst.module.string(body.a(i)));
        default: break;
      }
    }
    return `%v${v}`;
  }

  /** The value as a Value text (narrow representations are boxed in place). */
  boxed(v: number): string {
    const rep = this.body.valueRep(this.body.resolve(v));
    return rep === REP_VALUE ? this.val(v) : this.cg.box(this.val(v), rep);
  }

  private res(i: number): string { return `%v${this.body.result(i)}`; }

  private setAlias(i: number, text: string): void {
    const r = this.body.result(i);
    if (r >= 0) this.aliasText.set(r, text);
  }

  private frameField(field: "OFF_INSPECT_FRAME_FUNCTION" | "OFF_INSPECT_FRAME_COROUTINE" | "OFF_INSPECT_FRAME_DETAIL" | "OFF_INSPECT_FRAME_SITE"): string {
    return this.cg.assign(`getelementptr inbounds i8, ptr %dbg.frame, i32 ${this.cg.codec.layout[field]}`);
  }

  /** Runs `call` when the debugger asked for more than the record: the flag is off without a client. */
  private whenArmed(call: () => void): void {
    const cg = this.cg, slow = cg.newLabel("dbg.armed"), done = cg.newLabel("dbg.go");
    const gate = cg.assign("load atomic i8, ptr %dbg.thread acquire, align 1");
    cg.enterIf(cg.assign(`icmp ne i8 ${gate}, 0`), slow, done);
    call();
    cg.continueAt(done);
  }

  /** Links the record of this call (InspectFrame in AbiSpec.lean) into the list of the thread. `unlinkFrame` is in front of every
   *  return: an exception leaves a function by one too. */
  private linkFrame(symbol: string, epoch: number, site: number): void {
    const cg = this.cg;
    const { moduleKey } = this.inst.module, { line, col } = this.inspect!.position(site), coroutine = this.inst.func.coroStep === true;
    const flags = (moduleKey.endsWith(".tsx") ? INSPECT_TSX : 0) | (coroutine ? INSPECT_COROUTINE : 0);
    const texts = [debugRows(this.body, this.inspect!, moduleKey), moduleKey, splitDefKey(this.inst.defKey as DefKey).declPath];
    const known = `lith_inspect.${symbol}`, fn = llGlobal(known);
    cg.unit.defineGlobal(known, `${fn} = private unnamed_addr constant ${cg.codec.layout.LL_INSPECT_FUNCTION} { ${texts.map(text => `ptr ${cg.unit.strConst(text)}`).join(", ")}, ` +
      `i32 ${epoch}, i32 ${this.inst.func.defIdx}, i32 ${line - 1}, i32 ${col - 1}, i32 ${flags} }, align 8`);
    cg.prologue.push(`  %dbg.frame = alloca ${cg.codec.layout.LL_INSPECT_FRAME}, align 8`);
    cg.line(`%dbg.thread = call ptr ${inspectEntry(cg.unit, "lith_inspect_thread")}()`);
    cg.line(`%dbg.top = getelementptr inbounds i8, ptr %dbg.thread, i32 ${cg.codec.layout.OFF_INSPECT_TOP}`);
    cg.line(`%dbg.previous = load ptr, ptr %dbg.top, align ${cg.codec.align}`);
    cg.line(`store ptr %dbg.previous, ptr %dbg.frame, align ${cg.codec.align}`);
    cg.line(`store ptr ${fn}, ptr ${this.frameField("OFF_INSPECT_FRAME_FUNCTION")}, align ${cg.codec.align}`);
    if (coroutine) cg.line(`store ${cg.codec.word} ${this.boxed(this.inst.func.env)}, ptr ${this.frameField("OFF_INSPECT_FRAME_COROUTINE")}, align ${cg.codec.align}`);
    // `detail` and `site`
    cg.line(`store i64 0, ptr ${this.frameField("OFF_INSPECT_FRAME_DETAIL")}, align 4`);
    cg.line(`store ptr %dbg.frame, ptr %dbg.top, align ${cg.codec.align}`);
    // __performThen registers one distinct reaction per branch. __runJob
    // receives the same job even when several branches share one promise.
    const promise = makeModuleKey("std", "src/async/promise.ts");
    const register = this.inst.defKey === makeDefKey(promise, "__performThen");
    const run = this.inst.defKey === makeDefKey(promise, "__runJob");
    if (register || run || coroutine) this.whenArmed(() => {
      const job = register || run ? this.boxed(this.inst.func.params[register ? 1 : 0]!) : "0";
      cg.line(`call void ${inspectEntry(cg.unit, "lith_inspect_enter")}(ptr %iso, ${cg.codec.word} ${job}, i32 ${register ? 1 : 0})`);
    });
    const kind = this.view.inspectConsole?.get(this.inst.defKey);
    if (kind !== undefined) {
      const args = this.inst.func.params[0];
      if (args === undefined || (this.body.valueRep(args) !== REP_REF && this.body.valueRep(args) !== REP_VALUE)) throw this.ice("invalid console rest binding");
      const console = inspectEntry(cg.unit, "lith_inspect_console");
      cg.line(`call void ${console}(ptr %iso, i32 ${kind}, ${cg.codec.word} ${this.boxed(args)})`);
    }
  }

  /** In front of the return that ends block `b`. */
  private unlinkFrame(b: number): void {
    const cg = this.cg;
    if (this.body.debugSuspends?.has(b)) this.whenArmed(() => cg.line(`call void ${inspectEntry(cg.unit, "lith_inspect_suspend")}(ptr %iso)`));
    cg.line(`store ptr %dbg.previous, ptr %dbg.top, align ${cg.codec.align}`);
  }

  private poll(i: number): void {
    if (!this.inspect) throw this.ice("inspect poll outside an inspect image");
    const cg = this.cg;
    // Whoever asks for a stack, also without a client, sees the line.
    cg.line(`store i32 ${this.body.a(i) + 1}, ptr ${this.frameField("OFF_INSPECT_FRAME_SITE")}, align 4`);
    const values = this.body.listOperands(i);
    this.maxRoots = Math.max(this.maxRoots, values.length);
    const slow = cg.newLabel("dbg.poll"), done = cg.newLabel("dbg.next");
    const flag = cg.assign(`load atomic i8, ptr %dbg.thread acquire, align 1`);
    const armed = cg.assign(`icmp uge i8 ${flag}, ${INSPECT_STATEMENTS}`);
    cg.enterIf(armed, slow, done);
    // The certified prefix names the current lexical values. Keep their DWARF
    // ranges confined to this poll; user code can change them on resumption.
    const dwarf = this.dwarf;
    const variables: { id: number; guard: number; loc: number }[] = [];
    if (dwarf) {
      const dbg = this.inspect;
      forBindings(this.body, this.body.a(i), (id, name, operand, guard) => {
        if (operand < 0) return;
        const { site } = this.body.debugOrigins!.get(id)!;
        let variable = dwarf.bindings.get(id);
        if (variable === undefined) {
          variable = { id: dbg.variable(dwarf.scope, this.body, site, name, "Value"), type: "Value" };
          dwarf.bindings.set(id, variable);
        }
        variables.push({ id: variable.id, guard, loc: dbg.placeOf(dwarf.scope, this.body, site) });
      });
    }
    const originals: string[] = [];
    for (let k = 0; k < values.length; k++) {
      const p = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr %dbg.roots, i32 ${k}`);
      const v = this.body.resolve(values[k]!);
      const value = this.boxed(this.pollBoxes.has(v) ? this.body.a(this.body.valueDef(v)) : v);
      originals.push(value);
      cg.line(`store ${cg.codec.word} ${value}, ptr ${p}, align ${cg.codec.align}`);
    }
    variables.forEach(({ id, guard, loc }, k) => {
      let value = originals[k]!;
      if (guard >= 0) {
        const live = cg.assign(`icmp eq ${cg.codec.word} ${originals[guard]}, ${cg.codec.yes}`);
        const visible = cg.assign(`select i1 ${live}, ${cg.codec.word} ${value}, ${cg.codec.word} poison`);
        value = visible;
      }
      cg.line(`#dbg_value(${cg.codec.word} ${value}, !${id}, !DIExpression(), !${loc})`);
    });
    const poll = inspectEntry(cg.unit, "lith_inspect_poll");
    cg.line(`call void ${poll}(ptr %iso, i32 ${this.body.a(i)}, ptr ${values.length ? "%dbg.roots" : "null"}, i32 ${values.length})`);
    // A write changes the certified root only while this poll is active.
    // The owner never retains a pointer into a generated stack frame.
    forBindings(this.body, this.body.a(i), (id, _name, k) => {
      if (k < 0) return;
      const slot = this.body.debugOrigins!.get(id)!.home;
      if (!slot) return;
      const p = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr %dbg.roots, i32 ${k}`);
      const word = cg.assign(`load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
      const changed = cg.tmp(), write = cg.newLabel("dbg.write"), next = cg.newLabel("dbg.skip");
      cg.line(`${changed} = icmp ne ${cg.codec.word} ${word}, ${originals[k]}`);
      cg.enterIf(changed, write, next);
      let scalar = unboxTo(cg, word, REP_VALUE, word, slot.rep);
      if (slot.rep === REP_BOOL) {
        const widened = cg.assign(`zext i1 ${scalar} to i32`);
        scalar = widened;
      }
      cg.line(`store ${slot.rep === REP_BOOL ? "i32" : cg.codec.llType(slot.rep)} ${scalar}, ptr %ls${slot.index}, align ${cg.codec.align}, ${TBAA_SLOT}`);
      cg.continueAt(next);
    });
    cg.continueAt(done);
    for (const { id, loc } of variables) cg.line(`#dbg_value(${cg.codec.word} poison, !${id}, !DIExpression(), !${loc})`);
  }

  /** `replaceable`: the archive declares the hot capability (dev only): the entry is a `musttail` trampoline through a
   *  writable `@lith_fslot.*`; otherwise the function is emitted under its own entry symbol and LLVM inlines it directly. */
  emit(replaceable = false, hotEpoch = 0, newSlot = false, imageEpoch = hotEpoch): string {
    if (!Number.isSafeInteger(hotEpoch) || hotEpoch < 0 || (!replaceable && hotEpoch !== 0)) throw this.ice("invalid hot epoch");
    const fn = this.inst.func;
    const body = fn.body;
    const cg = this.cg;
    const entry = cg.unit.sym.fn(this.inst.defKey);
    const hot = replaceable && fn.kind !== FK_INIT && fn.coroStep !== true;
    if (hotEpoch !== 0 && !hot) throw this.ice("hot epoch requires a replaceable function");
    const symbol = hot ? cg.unit.sym.fnImpl(this.inst.defKey, hotEpoch) : entry;
    // self is nonnull only when certainly not null: constructors and methods using this; a method not using this may receive null through the closure entry of its method value
    const nonnullSelf = fn.hasSelf && (fn.kind === FK_CTOR || (fn.kind === FK_METHOD && fn.usesThis === true));
    const params = fn.params.map((_, k) => `${this.cg.codec.llType(this.sig.params[k]!)}${k === 0 && nonnullSelf ? " nonnull" : ""} %a${k}`);
    if (fn.env >= 0) params.unshift("ptr nonnull %env");
    // Emitted in reverse post-order (definitions before uses, which alias texts rely on): layout order has no meaning, and blocks unreachable from the entry are not emitted
    const cfg = computeCfg(body), order = cfg.rpo;
    const dbg = cg.unit.debug;
    const firstSite = dbg === undefined && !cg.unit.dev ? NO_SITE : this.firstSite(order);
    // -g carries variables without an inspector frame or runtime polls.
    const ret = cg.codec.llRetType(this.sig.ret);
    const args: DebugParam[] = [];
    if ((this.inspect || this.view.debugInfo) && dbg) {
      args.push({ name: "iso", llvm: "ptr", type: "ptr" });
      if (fn.env >= 0) args.push({ name: "env", llvm: "ptr", type: "closure" });
      this.sig.params.forEach((rep, k) => {
        const llvm = this.cg.codec.llType(rep);
        args.push({ name: `a${k}`, llvm, type: debugType(rep, llvm) });
      });
    }
    const signature = args.length ? dbg!.signature(debugType(this.sig.ret, ret), args) : undefined;
    const makesErrors = this.view.makesErrors(this.inst.defKey);
    // a coroutine step is shown under the name of the function it was made from
    const declared = splitDefKey(this.inst.defKey as DefKey).declPath;
    const shown = fn.coroStep === true ? declared.slice(0, -CORO_STEP_SUFFIX.length) : declared;
    const scope = dbg?.subprogram(this.inst.defKey, symbol, dbg.lineOf(firstSite), signature, makesErrors, shown);
    if (dbg && fn.awaits?.length) dbg.adapter(cg.unit.sym.cthunk(this.view.canonical(this.inst.defKey), this.inst.repKey), this.inst.defKey, shown, fn.awaits);
    if (dbg && scope !== undefined && signature !== undefined) {
      this.dwarf = { scope, bindings: new Map() };
      args.forEach((param, k) => {
        const index = k - (fn.env >= 0 ? 2 : 1);
        const bind = index < 0 ? undefined : body.debugSSA?.get(fn.params[index]!)?.[0];
        const name = bind === undefined ? undefined : body.debugOrigins?.get(bind)?.name;
        const id = dbg.variable(scope, body, firstSite, name || param.name, param.type, k + 1);
        if (bind !== undefined) this.dwarf!.bindings.set(bind, { id, type: param.type });
        cg.prologue.push(`  #dbg_value(${param.llvm} %${param.name}, !${id}, !DIExpression(), !${dbg.location(scope, firstSite)})`);
      });
    }
    fn.localSlots.forEach((t, k) => {
      const rep = localRep(this.view, t);
      // A bool slot is i32 in memory (the convention of loadSlot / storeSlot and heap slots): allocating i1 would make 4-byte accesses out of bounds (LLVM treats that as UB and deletes branches)
      const ty = rep === REP_BOOL ? "i32" : this.cg.codec.llType(rep);
      cg.prologue.push(`  %ls${k} = alloca ${ty}, align 8`);
      if (this.dwarf && dbg && scope !== undefined) {
        const source = !this.inspect && body.debugOrigins ? [...body.debugOrigins.values()].find(o => o.slot === k) : undefined;
        const id = dbg.variable(scope, body, source?.site ?? firstSite, source?.name ?? `ls${k}`, debugType(rep, ty));
        cg.prologue.push(`  #dbg_declare(ptr %ls${k}, !${id}, !DIExpression(), !${dbg.location(scope, firstSite)})`);
      }
      const init = rep === REP_F64 || rep === REP_F32 ? "0.0" : rep === REP_REF ? "null" : rep === REP_VALUE ? cg.codec.undef : "0";
      cg.prologue.push(`  store ${ty} ${init}, ptr %ls${k}, align 8`);
    });
    // The location of a call is its instruction's source position; one without (synthesized code) and the terminator
    // take the previous known position, then the function's first one.
    let site = firstSite;
    const locate = (from: number): void => {
      if (dbg === undefined || scope === undefined) return;
      const loc = dbg.placeOf(scope, body, site);
      for (let k = from; k < cg.lines.length; k++) cg.lines[k] = withLocation(cg.lines[k]!, loc, this.view.debugInfo === true);
    };
    const incomingByTarget = new Map<number, { readonly label: string; readonly rawArgs?: readonly number[]; readonly versioned?: readonly string[] | undefined; readonly catchVal?: string }[]>(); // detour-ok: single-pass O(B+E) phi incoming index per function
    for (const b of order) {
      cg.lines.length = 0;
      cg.curLabel = `bb${b}`;
      if (this.inspect && b === body.entryBlock) {
        this.linkFrame(symbol, imageEpoch, firstSite);
        locate(0);
      }
      if (body.debugSSA) {
        const first = this.instsOf(b).find(i => body.instSites.get(i) >= 0);
        site = first !== undefined ? body.instSites.get(first) : body.termSite(b) >= 0 ? body.termSite(b) : firstSite;
        if (b === body.entryBlock) for (const v of fn.params) {
          for (const id of body.debugSSA.get(v)?.slice(1) ?? []) this.debugBinding(v, id);
        }
        for (const v of body.blockParams(b)) this.debugValue(v);
      }
      const handler = body.unwindBlock(b);
      cg.excLabel = handler >= 0 ? `lp${handler}` : "exc";
      for (const i of this.instsOf(b)) {
        const from = cg.lines.length;
        const at = body.instSites.get(i);
        if (at >= 0) site = at;
        this.instr(i, cfg.preds);
        if (body.debugSSA) this.debugValue(body.result(i));
        locate(from);
      }
      const termFrom = cg.lines.length;
      const termAt = body.termSite(b);
      if (termAt >= 0) site = termAt;
      const versioned = cg.unit.numbering && !dbg ? numberArrayLoop(this, cfg, b) ?? byteLoop(this, cfg, b) : undefined;
      const outEdges = this.term(b);
      locate(termFrom);
      const endLbl = cg.curLabel;
      this.blockText.set(b, [...cg.lines]);
      if (outEdges !== undefined) {
        const via = this.edgeBlocks(outEdges);
        for (let k = 0; k < outEdges.length; k++) {
          const e = outEdges[k]!;
          if (body.blockParams(e.target).length === 0 || (via[k]! >= 0 && via[k] !== k)) continue;
          let list = incomingByTarget.get(e.target);
          if (list === undefined) incomingByTarget.set(e.target, (list = []));
          list.push({ label: via[k] === k ? `bb${b}.e${k}` : endLbl, rawArgs: e.args, versioned });
        }
      }
    }
    // The pending exception is the only argument on an unwind edge. All
    // throwing blocks with the same handler can share its load and clear.
    const landingPads = order.filter(b => cg.excTargets.has(`lp${b}`));
    for (const b of landingPads) {
      if (body.blockParams(b).length > 0) {
        let list = incomingByTarget.get(b);
        if (list === undefined) incomingByTarget.set(b, (list = []));
        list.push({ label: `catch${b}`, catchVal: `%ex${b}` });
      }
    }
    const out: string[] = [];
    // A never function still returns the exception result to its caller; do not mark it noreturn.
    // The frame of a function that makes errors is recognized by its mark, so it has to exist.
    const attrs = this.view.types.getType(fn.retType)?.tag === TY_NEVER ? " cold noinline" : makesErrors ? " noinline" : "";
    // Dev objects retain bodies whose descriptors are absent from the current root.
    // On x86 ELF, relocations from shared jump tables can keep those sections alive
    // through --gc-sections. Keep branch targets local to each discardable body.
    // A call in tail position would take the frame of its caller out of the `stack` of an error.
    const branches = cg.unit.dev ? ' "no-jump-tables"="true" "disable-tail-calls"="true"' : "";
    out.push("entry:");
    pushAll(out, cg.prologueText());
    if (this.maxRoots) out.push(`  %dbg.roots = alloca ${cg.codec.word}, i32 ${this.maxRoots}, align ${cg.codec.align}`);
    // Stack check (open world: at every function entry): a frame address below the stack_limit of the isolate ABI header (thread stack low bound + the runtime's
    // STACK_RESERVE) is a runtime trap (exit code 2), not SIGSEGV. Compared inline, without a runtime call
    out.push(`  %stk.fp = call ptr ${cg.unit.useExternFn("llvm.frameaddress.p0", "ptr", ["i32"])}(i32 0)`);
    out.push(`  %stk.lp = getelementptr inbounds i8, ptr %iso, ${cg.codec.word} ${cg.codec.layout.OFF_ISOLATE_STACK_LIMIT}`);
    out.push(`  %stk.limit = load ${cg.codec.word}, ptr %stk.lp, align ${cg.codec.align}`);
    out.push(`  %stk.sp = ptrtoint ptr %stk.fp to ${cg.codec.word}`);
    out.push(`  %stk.low = icmp ult ${cg.codec.word} %stk.sp, %stk.limit`);
    // The cold helper may return in an embedded program. Propagate its terminal failure directly.
    out.push(`  br i1 %stk.low, label %stk.trap, label %bb${body.entryBlock}`);
    out.push("stk.trap:");
    out.push(`  call void ${cg.unit.useExternFn(CG_STACK_EXHAUSTED, "void", [])}()${cg.unit.numbering ? " nounwind" : ""}`);
    out.push(`  ret ${ret} ${cg.codec.exceptionResult(this.sig.ret)}`);
    if (dbg && scope !== undefined && this.view.debugInfo) {
      const loc = dbg.location(scope, firstSite);
      out.forEach((line, k) => { out[k] = withLocation(line, loc, true); });
    }
    if (cg.unit.scalarLeaves.has(this.inst.defKey)) {
      // Retain the public stack probe and pair ABI. Only local direct calls
      // use the always-inline body, which cannot add a frame to a call chain.
      const type = cg.codec.numberType;
      const flat = symbol + ".scalar";
      cg.unit.define(flat, { ret: type, params, linkage: "internal", attrs: " alwaysinline" },
        ["entry:", ...this.blockText.get(body.entryBlock)!, "}"].join("\n"));
      out.push(`bb${body.entryBlock}:`, `  %scalar = call ${type} ${llGlobal(flat)}(${params.join(", ")})`,
        `  %result = insertvalue ${ret} zeroinitializer, ${type} %scalar, 0`, `  ret ${ret} %result`);
    } else for (const b of order) {
      out.push(`bb${b}:`);
      pushAll(out, this.phis(b, incomingByTarget.get(b)));
      pushAll(out, this.blockText.get(b)!);
    }
    for (const b of landingPads) {
      // Landing block: reads the exception value, clears the pending exception, and takes it into the handler
      out.push(`lp${b}:`);
      if (this.inspect) out.push(`  call void ${inspectEntry(cg.unit, "lith_inspect_exception")}(ptr %iso, i32 0)`);
      out.push(`  %ex${b} = call ${cg.codec.word} ${cg.unit.useRt("lithrt_isolate_exception")}(ptr %iso)`);
      // A cooperative exit propagates like a failed call but must never enter a JS handler.
      cg.excTargets.add("exc");
      out.push(`  %terminal${b} = icmp eq ${cg.codec.word} %ex${b}, ${cg.codec.exception}`);
      out.push(`  br i1 %terminal${b}, label %exc, label %catch${b}`, `catch${b}:`);
      out.push(`  call void ${cg.unit.useRt("lithrt_isolate_set_exception")}(ptr %iso, ${cg.codec.word} ${cg.codec.hole})`);
      out.push(`  br label %bb${b}`);
    }
    if (cg.excTargets.has("exc")) {
      out.push("exc:");
      if (this.inspect) {
        out.push(`  call void ${inspectEntry(cg.unit, "lith_inspect_exception")}(ptr %iso, i32 1)`);
        out.push(`  store ptr %dbg.previous, ptr %dbg.top, align ${cg.codec.align}`);
      }
      out.push(`  ret ${ret} ${cg.codec.exceptionResult(this.sig.ret)}`);
    }
    out.push("}");
    cg.unit.define(symbol, {
      ret, params: ["ptr noalias nonnull %iso", ...params], linkage: hot ? "hidden" : "",
      attrs: attrs + branches, scope,
    }, out.join("\n"));
    if (hot && (hotEpoch === 0 || newSlot)) {
      const slot = cg.unit.sym.fslot(this.inst.defKey);
      // ELF must collect each slot with its initial body: a shared .data section would
      // retain dead implementations and their otherwise unreachable globals.
      cg.unit.defineHotSlot(slot, `${llGlobal(slot)} = hidden global ptr ${llGlobal(symbol)}, align 8, !associated !{ptr ${llGlobal(symbol)}}`);
      const args = ["ptr %iso", ...(fn.env >= 0 ? ["ptr %env"] : []), ...fn.params.map((_, k) => `${this.cg.codec.llType(this.sig.params[k]!)} %a${k}`)];
      cg.unit.define(entry, { ret, params: args, linkage: "hidden" }, [
        `  %fp = load ptr, ptr ${llGlobal(slot)}, align 8`,
        `  ${ret === "void" ? "" : "%result = "}musttail call ${ret} %fp(${args.join(", ")})`,
        `  ret ${ret === "void" ? "void" : ret + " %result"}`,
        "}",
      ].join("\n"));
    }
    return entry;
  }

  /** The first source position of the body in emission order (the function's DISubprogram line). */
  private firstSite(order: readonly number[]): number {
    const body = this.body;
    for (const b of order) {
      for (const i of this.instsOf(b)) if (body.instSites.get(i) >= 0) return body.ownSite(body.instSites.get(i));
      if (body.termSite(b) >= 0) return body.ownSite(body.termSite(b));
    }
    return NO_SITE;
  }

  /** Emit only surviving definitions, after the instruction or the entire phi group. */
  private debugValue(v: number): void {
    for (const bind of this.body.debugSSA?.get(v) ?? []) this.debugBinding(v, bind);
  }

  private debugBinding(v: number, bind: number): void {
    if (!this.dwarf) return;
    const { name, site } = this.body.debugOrigins?.get(bind) ?? {};
    if (!name || site === undefined) return;
    const dbg = this.cg.unit.debug!;
    const { bindings, scope } = this.dwarf;
    const rep = this.body.valueRep(v);
    const llvm = this.cg.codec.llType(rep);
    const type = debugType(rep, llvm);
    let variable = bindings.get(bind);
    if (variable === undefined) {
      variable = { id: dbg.variable(scope, this.body, site, name, type), type };
      bindings.set(bind, variable);
    }
    // A narrowed scalar cannot be interpreted as the original boxed Value.
    // End that range until a definition with a compatible representation returns.
    const operand = variable.type === type ? this.val(v) : "poison";
    this.cg.line(`#dbg_value(${llvm} ${operand}, !${variable.id}, !DIExpression(), !${dbg.placeOf(scope, this.body, site)})`);
  }

  private phis(b: number, rawIncoming: readonly { readonly label: string; readonly rawArgs?: readonly number[]; readonly versioned?: readonly string[] | undefined; readonly catchVal?: string }[] | undefined): string[] {
    const body = this.body;
    const params = body.blockParams(b);
    if (params.length === 0) return [];
    // A MIR-reachable unwind handler whose guarded blocks emit no throwing LLVM call has 0 LLVM
    // predecessors, yet still defines its block params (`%vN = phi ty `) for downstream phi uses.
    const incoming = rawIncoming === undefined
      ? []
      : rawIncoming.map((inc) => ({
          label: inc.label,
          args: inc.versioned ?? (inc.rawArgs !== undefined ? inc.rawArgs.map((a) => this.val(a)) : [inc.catchVal!]),
        }));
    return params.map((p, k) => `  %v${p} = phi ${this.cg.codec.llType(body.valueRep(p))} ${incoming.map((inc) => `[ ${inc.args[k]!}, %${inc.label} ]`).join(", ")}`);
  }

  /** For each edge out of a block, the edge whose block `bb<b>.e<k>` it goes through, or -1 when it goes straight to its target.
   * A phi tells its entries apart by predecessor: edges into one target need a predecessor for each list of arguments. */
  private edgeBlocks(edges: readonly Edge[]): readonly number[] {
    const { body } = this;
    const lists = new Map<number, number[]>(); // target -> the first edge with each list of arguments
    return edges.map(({ target, args }, k) => {
      const seen = lists.get(target);
      if (seen === undefined) {
        lists.set(target, [k]);
        return -1;
      }
      const at = seen.findIndex(j => edges[j]!.args.every((a, n) => body.resolve(a) === body.resolve(args[n]!)));
      if (at < 0) seen.push(k);
      return at < 0 ? k : at === 0 ? -1 : seen[at]!;
    });
  }

  /** End `b` with `line`, given the label each edge branches to. */
  private branch(b: number, line: (labels: readonly string[]) => string): readonly Edge[] {
    const { cg } = this;
    const edges = this.body.edges(b);
    const via = this.edgeBlocks(edges);
    cg.line(line(edges.map((e, k) => via[k]! < 0 ? `%bb${e.target}` : `%bb${b}.e${via[k]!}`)));
    edges.forEach((e, k) => {
      if (via[k] === k) cg.lines.push(`bb${b}.e${k}:`, `  br label %bb${e.target}`);
    });
    return edges;
  }

  private term(b: number): readonly Edge[] | undefined {
    const body = this.body;
    const cg = this.cg;
    const tv = body.termVal(b);
    switch (body.termOp(b)) {
      case T_JUMP: {
        const edges = body.edges(b);
        cg.line(`br label %bb${edges[0]!.target}`);
        return edges;
      }
      case T_BR: return this.branch(b, ([yes, no]) => `br i1 ${this.val(tv)}, label ${yes!}, label ${no!}`);
      case T_SWITCH: {
        const cases = body.switchCases(b);
        return this.branch(b, ([otherwise, ...arms]) =>
          `switch i32 ${this.val(tv)}, label ${otherwise!} [ ${arms.map((l, k) => `i32 ${cases[k]!}, label ${l}`).join(" ")} ]`);
      }
      case T_RETURN: {
        if (this.inspect) this.unlinkFrame(b);
        const rep = this.sig.ret;
        if (cg.unit.scalarLeaves.has(this.inst.defKey)) cg.line(`ret ${cg.codec.numberType} ${this.val(tv)}`);
        else cg.returnDirect(rep, rep === REP_VOID ? "" : this.val(tv));
        return undefined;
      }
      case T_THROW:
        // Two throws of one function would become one call, with line 0.
        cg.line(`call void ${cg.unit.useRt("lithrt_isolate_set_exception")}(ptr %iso, ${cg.codec.word} ${this.val(tv)})${cg.unit.debug !== undefined && cg.unit.dev ? " nomerge" : ""}`);
        cg.gotoExc();
        return undefined;
      case T_UNREACHABLE: cg.line("unreachable"); return undefined;
      default: throw this.ice(`b${b}: unsupported terminator ${body.termOp(b)}`);
    }
  }

  private receiver(value: number): ProvenReceiverDemand {
    return this.cg.unit.dev ? OPEN_RECEIVERS : receiverOf(this.view, this.inst, value);
  }

  private instr(i: number, preds: ReadonlyMap<number, readonly number[]>): void {
    const body = this.body;
    const cg = this.cg;
    const code = body.op(i);
    const r = body.result(i);
    switch (code) {
      case OP_CONST_NUM: case OP_CONST_BOOL: case OP_CONST_NULL: case OP_CONST_UNDEF: case OP_CONST_STR: case OP_CONST_I32: return;
      case OP_DBG_SAFEPOINT: this.poll(i); return;
      case OP_CONVERT_WIDEN: this.aliasText.set(r, this.val(body.a(i))); return;
      case OP_CONVERT_CHECK: this.convertCheck(i); return;
      case OP_GLOBAL_GET: case OP_GLOBAL_SET: {
        const p = this.globalSlot(NUM_GOFF, this.def(body.a(i)));
        if (code === OP_GLOBAL_GET) this.loadSlot(r, p);
        else this.storeSlot(body.b(i), p);
        return;
      }
      case OP_TDZ_CHECK: {
        const p = this.globalSlot(NUM_GOFF_TDZ, this.view.canonical(this.def(body.a(i))));
        const f = cg.tmp();
        const ok = cg.tmp();
        cg.line(`${f} = load i32, ptr ${p}, align 4, ${TBAA_SLOT}`);
        cg.line(`${ok} = icmp ne i32 ${f}, 0`);
        cg.guard(ok, RAISE_REFERENCE_ERROR, `ReferenceError: Cannot access '${this.inst.module.string(body.b(i))}' before initialization`);
        return;
      }
      case OP_TDZ_MARK:
        cg.line(`store i32 1, ptr ${this.globalSlot(NUM_GOFF_TDZ, this.view.canonical(this.def(body.a(i))))}, align 4, ${TBAA_SLOT}`);
        return;
      case OP_FIELD_GET: case OP_FIELD_SET: {
        const owner = body.fixOperand(i, 0);
        if (owner < 0) {
          const slot = shapeSlot(this.inst.module, body.extra.get(shapeBase(owner)), body.fixOperand(i, 1));
          const stack = body.isStackObject(body.a(i));
          if (slot === 0 || (!stack && code === OP_FIELD_SET)) throw this.ice("invalid shape field");
          const ptr = cg.objectSlot(this.val(body.a(i)), slot);
          // A deleted heap slot is VAL_HOLE. A later re-add lives in ext.
          if (!stack) this.aliasText.set(r, objectValueSlot(cg, ptr, cg.box(this.val(body.a(i)), REP_REF), this.inst.module.string(body.fixOperand(i, 1))));
          else if (code === OP_FIELD_GET) this.loadSlot(r, ptr);
          else this.storeSlot(body.fixOperand(i, 2), ptr);
          return;
        }
        const cls = this.def(owner);
        const name = this.inst.module.string(body.fixOperand(i, 1));
        const nf = this.native?.classes.get(this.view.canonical(cls))?.fields;
        if (nf !== undefined) {
          // Native class (Rust layout, no TS slots): read at the manifest offset and width; all fields are read-only in the manifest (writable reference fields go through setters, not done in dev)
          const f = nf.get(name);
          if (f === undefined || code === OP_FIELD_SET) throw this.ice(`${code === OP_FIELD_SET ? "write to" : "read of"} field ${name} of native class ${cls}`);
          try {
            this.aliasText.set(r, loadNativeField(cg, this.val(body.a(i)), f, this.body.valueRep(r)));
          } catch (e) {
            throw this.ice(e instanceof Error ? e.message : String(e));
          }
          return;
        }
        const stack = body.isStackObject(body.a(i));
        const join = fieldGuard(cg, stack, this.view, cls, name, this.val(body.a(i)),
          code === OP_FIELD_SET ? () => this.boxed(body.fixOperand(i, 2)) : undefined,
          code === OP_FIELD_GET ? body.valueRep(r) : REP_VOID);
        const s = cg.number(NUM_SLOT, cls, name, cg.unit.sym.slot(cls, name));
        const s1 = cg.tmp();
        const p = cg.tmp();

        cg.line(`${s1} = add i32 ${s}, ${OFF_SLOTS / cg.codec.align}`);
        cg.line(`${p} = getelementptr inbounds ${cg.codec.word}, ptr ${this.val(body.a(i))}, i32 ${s1}`);
        // Deletable fields (object-layout.ts fieldDeletable): VAL_HOLE in the slot means deleted, and reads and writes go to the object's ext table
        // alloc.stack objects never have fields deleted (certificate StackConfined: used only as the object of field.get / field.set), so no ext slow path: otherwise the object pointer
        // would go to the runtime through ptrtoint, the alloca would escape and LLVM SROA could not remove it
        const obj = this.val(body.a(i));
        const tier = body.subop(i);
        if (code === OP_FIELD_GET) {
          if (fieldGuardBeforeRetain(tier)) guardObjectWrite(cg, obj);
          if (!stack && deletableField(this.view, cls, name) !== undefined) {
            this.aliasText.set(r, objectValueSlot(cg, p, cg.box(obj, REP_REF), name));
          } else this.loadSlot(r, p);
        } else {
          const v = body.fixOperand(i, 2);
          if (tier === FIELD_RUNTIME) {
            if (!hiddenField(this.view, cls, name)) guardObjectWrite(cg, obj);
            if (body.valueRep(body.resolve(v)) === REP_VALUE) objectValueSlot(cg, p, cg.box(obj, REP_REF), name, this.val(v));
            else this.storeSlot(v, p);
          } else {
            // Value stores already guarded on the old read, before rc.inc.
            if (fieldGuardBeforeRetain(tier) && body.valueRep(body.resolve(v)) !== REP_VALUE) guardObjectWrite(cg, obj);
            this.storeSlot(v, p);
          }
        }
        if (join) this.setAlias(i, join(code === OP_FIELD_GET ? this.val(r) : ""));
        return;
      }
      case OP_LOCAL_GET: this.loadSlot(r, `%ls${body.a(i)}`); return;
      case OP_LOCAL_SET: this.storeSlot(body.b(i), `%ls${body.a(i)}`); return;
      case OP_NUM_UNOP: this.numUnop(i); return;
      case OP_NUM_BINOP: this.numBinop(i); return;
      case OP_NUM_CMP: {
        const rep = body.valueRep(body.resolve(body.a(i)));
        const pred = rep === REP_U32 ? "icmp u" : rep === REP_I64 || rep === REP_I32 ? "icmp s" : "fcmp o";
        const op = RELATION.get(body.subop(i));
        if (op === undefined) throw this.ice(`num.cmp ${body.subop(i)}`);
        cg.line(`${this.res(i)} = ${pred}${op} ${cg.codec.llType(rep)} ${this.val(body.a(i))}, ${this.val(body.b(i))}`);
        return;
      }
      case OP_NUM_IS_I32: {
        const d = this.val(body.a(i));
        const ge = cg.assign(`fcmp oge ${cg.codec.numberType} ${d}, -2147483648.0`);
        const lt = cg.assign(`fcmp olt ${cg.codec.numberType} ${d}, 2147483648.0`);
        const inr = cg.assign(`and i1 ${ge}, ${lt}`);
        const safe = cg.assign(`select i1 ${inr}, ${cg.codec.numberType} ${d}, ${cg.codec.numberType} 0.0`);
        const n = cg.assign(`fptosi ${cg.codec.numberType} ${safe} to i32`);
        const back = cg.assign(`sitofp i32 ${n} to ${cg.codec.numberType}`);
        const eq = cg.assign(`fcmp oeq ${cg.codec.numberType} ${back}, ${d}`);
        cg.line(`${this.res(i)} = and i1 ${inr}, ${eq}`);
        return;
      }
      case OP_NUM_TO_I32: cg.line(`${this.res(i)} = fptosi ${cg.codec.numberType} ${this.val(body.a(i))} to i32`); return;
      case OP_STRICT_EQ: this.strictEq(i); return;
      case OP_STR_CMP: {
        const op = RELATION.get(body.subop(i));
        if (op === undefined) throw this.ice(`str.cmp ${body.subop(i)}`);
        const c = cg.assign(`call i32 ${cg.unit.useRt("lithrt_string_compare")}(ptr ${cg.heap()}, ptr ${this.val(body.a(i))}, ptr ${this.val(body.b(i))})`);
        cg.line(`${this.res(i)} = icmp s${op} i32 ${c}, 0`);
        return;
      }
      case OP_TRUTHY: this.truthy(i); return;
      case OP_BOOL_NOT: cg.line(`${this.res(i)} = xor i1 ${this.val(body.a(i))}, true`); return;
      case OP_NULLISH_TEST: cg.line(`${this.res(i)} = ${cg.codec.nullish(cg, this.val(body.a(i)))}`); return;
      case OP_TYPEOF: this.typeofOp(i); return;
      case OP_INSTANCEOF: {
        const cls = this.def(body.b(i));
        const lo = cg.number(NUM_PRE, cls, "", sym.pre(cls));
        const hi = cg.number(NUM_PRE_END, cls, "", sym.preEnd(cls));


        instanceTest(cg, this.res(i), this.boxed(body.a(i)), lo, hi);
        return;
      }
      case OP_CONVERT_COERCE: this.coerceString(i); return;
      case OP_STR_CONCAT:
        cg.line(`${this.res(i)} = call ptr ${cg.unit.useRt("lithrt_string_concat")}(ptr ${cg.heap()}, ptr ${this.val(body.a(i))}, ptr ${this.val(body.b(i))}, i32 ${BIRTH_REGISTER_ZCT})`);
        this.stringLengthGuard(this.res(i));
        return;
      case OP_STR_JOIN: {
        const parts = body.listOperands(i);
        const fast = cg.unit.numbering && !cg.codec.narrow && (parts.length === 3 || parts.length === 4)
          ? this.shortJoin(parts) : undefined;
        const arr = `%parts${r}`;
        cg.prologue.push(`  ${arr} = alloca [${parts.length} x ptr], align 8`);
        parts.forEach((p, k) => {
          const slot = cg.assign(`getelementptr inbounds [${parts.length} x ptr], ptr ${arr}, i64 0, i64 ${k}`);
          cg.line(`store ptr ${this.val(p)}, ptr ${slot}, align ${cg.codec.align}`);
        });
        const result = fast ? cg.tmp() : this.res(i);
        cg.line(`${result} = call ptr ${cg.unit.useRt("lithrt_string_concat_n")}(ptr ${cg.heap()}, ptr ${arr}, i32 ${parts.length}, i32 ${BIRTH_REGISTER_ZCT})`);
        this.stringLengthGuard(result);
        if (fast) {
          const slowEnd = cg.curLabel;
          cg.continueAt(fast.done);
          cg.line(`${this.res(i)} = phi ptr [ ${result}, %${slowEnd} ], [ ${fast.value}, %${fast.end} ]`);
        }
        return;
      }
      case OP_CLASS_NEW: {
        const cls = this.def(body.a(i));
        const owner = cg.unit.hot && this.view.classInfo(cls);
        let t: string;
        if (owner && !owner.literalKeys) {
          // An unchanged creator (including a suspended coroutine) allocates
          // the latest generation without changing its own code or ABI.
          const def = owner.defKey;
          cg.unit.useNumber(NUM_TYID, def, "", cg.unit.sym.tyid(def));
          const cell = cg.unit.useExternData(sym.allocation(def), "ptr", true);
          const id = cg.tmp();
          t = cg.tmp();
          cg.line(`${id} = load ptr, ptr ${cell}, align 8`);
          cg.line(`${t} = load i32, ptr ${id}, align 4`);
        } else t = cg.number(NUM_TYID, cls, "", cg.unit.sym.tyid(cls));

        cg.allocChecked(this.res(i), `call ptr ${cg.unit.useRt("lithrt_slot_new")}(ptr ${cg.heap()}, i32 ${t}, i32 ${body.b(i)})`);
        return;
      }
      case OP_ALLOC_STACK: this.allocStack(i); return;
      case OP_OBJ_NEW: {
        const names = this.inst.module.shapeNames(body.fixOperand(i, 0));
        const key = sym.shapeKey(names);
        const shape = cg.unit.useShape(key, names);
        const t = cg.number(NUM_TYID, key, "", cg.unit.sym.tyid(key));

        cg.allocChecked(this.res(i), `call ptr ${cg.unit.useRt("lithrt_slot_new")}(ptr ${cg.heap()}, i32 ${t}, i32 ${body.a(i)})`);
        body.listOperands(i).forEach((v, k) => {
          const p = cg.objectSlot(this.res(i), shape.fields[k]!.slot);
          cg.line(`store ${cg.codec.word} ${this.val(v)}, ptr ${p}, align ${cg.codec.align}`);
        });
        return;
      }
      case OP_CLOSURE_MAKE: this.closureMake(i); return;
      case OP_CLOSURE_STATIC: {
        const target = this.view.canonical(this.def(body.a(i)));
        // A class value (`typeof C`): one static closure per class, whichever module synthesized the `@new` factory (`k === A` holds across modules)
        const cls = classCtorOf(this.view.types, body.valueType(r));
        if (cls !== undefined) {
          const key = sym.ctorKey(this.view.canonical(cls));
          this.setAlias(i, cg.unit.useClassValue(key, this.view.canonical(cls), target, cg.unit.sym.sclo(key)));
          return;
        }
        this.setAlias(i, cg.unit.useStaticClosure(target, cg.unit.sym.sclo(target)));
        return;
      }
      case OP_INSTANCEOF_VALUE: {
        const raw = cg.assign(`call ${cg.codec.word} ${cg.unit.useExternFn(INSTANCEOF_VALUE_FN, cg.codec.word, ["ptr", cg.codec.word, cg.codec.word])}(ptr %iso, ${cg.codec.word} ${this.val(body.a(i))}, ${cg.codec.word} ${this.val(body.b(i))})`);
        cg.checkedResult(raw, REP_VALUE);
        cg.line(`${this.res(i)} = icmp eq ${cg.codec.word} ${raw}, ${cg.codec.yes}`);
        return;
      }
      case OP_ENV_GET: case OP_CORO_LOAD: {
        const p = cg.closureSlot(this.val(body.a(i)), body.b(i));
        cg.line(`${this.res(i)} = load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
        return;
      }
      case OP_ENV_SET: case OP_CORO_SAVE: {
        const p = cg.closureSlot(this.val(body.a(i)), body.fixOperand(i, 0));
        cg.line(`store ${cg.codec.word} ${this.val(body.fixOperand(i, 1))}, ptr ${p}, align ${cg.codec.align}`);
        return;
      }
      case OP_BOX_NEW: {
        const rep = boxRep(this.view, body.valueType(r));
        // Header 14 also admits i64 loads, even when this capture stores one narrow scalar.
        const slots = slotWords(cg.codec, rep === REP_VALUE ? REP_VALUE : REP_I64);
        cg.allocChecked(this.res(i), `call ptr ${cg.unit.useRt("lithrt_gc_alloc")}(ptr %iso, i32 ${rep === REP_VALUE ? TYPE_CAPTURED_VALUE : TYPE_CAPTURED_SCALAR}, i32 ${slots}, i32 ${body.b(i)})`);
        const p = cg.assign(`getelementptr inbounds i8, ptr ${this.res(i)}, i64 ${OFF_BOX_VALUE}`);
        this.storeSlot(body.a(i), p);
        return;
      }
      case OP_BOX_GET: case OP_BOX_SET: {
        const p = cg.assign(`getelementptr inbounds i8, ptr ${this.val(body.a(i))}, i64 ${OFF_BOX_VALUE}`);
        if (code === OP_BOX_GET) this.loadSlot(r, p);
        else this.storeSlot(body.b(i), p);
        return;
      }
      case OP_ARR_NEW: this.arrNew(i); return;
      case OP_ARR_LEN: {
        const lp = cg.tmp();
        const l = cg.tmp();
        cg.line(`${lp} = getelementptr inbounds i8, ptr ${this.val(body.a(i))}, i64 ${OFF_ARRAY_LENGTH}`);
        cg.line(`${l} = load i32, ptr ${lp}, align 4, ${TBAA_SLOT}`);
        // i64 when m3-narrow-int changed the length to MTY_INT
        if (body.valueRep(body.result(i)) === REP_I64) cg.line(`${this.res(i)} = zext i32 ${l} to i64`);
        else cg.line(`${this.res(i)} = uitofp i32 ${l} to ${cg.codec.numberType}`);
        return;
      }
      case OP_ARR_GET: this.arrGet(i); return;
      case OP_ARR_SET: this.arrSet(i); return;
      case OP_CALL: this.call(i); return;
      case OP_CALL_CLOSURE: {
        // Plain call f(x): this_val = undefined; call with a receiver (CALLC_THIS, `.call / .apply / .bind`): item 0 of the list is this_val
        const all = body.listOperands(i);
        const withThis = (body.subop(i) & CALLC_THIS) !== 0;
        const args = withThis ? all.slice(1) : all;
        const thisVal = withThis ? this.val(all[0]!) : cg.codec.undef;
        const raw = r >= 0 ? this.res(i) : cg.tmp();
        const proven = (body.flags(i) & F_CALLEE_PROVEN) !== 0;
        if (body.subop(i) === 0 && (proven || cg.unit.numbering) && this.callCaptured(i, args, preds)) return;
        let callFn: string;
        if (proven) {
          const cp = cg.tmp();
          callFn = cg.tmp();
          cg.line(`${cp} = getelementptr inbounds i8, ptr ${this.val(body.a(i))}, i64 ${OFF_CLOSURE_CODE}`);
          cg.line(`${callFn} = load ptr, ptr ${cp}, align ${cg.codec.align}`);
        } else callFn = cg.unit.useExternFn(CG_CALL, cg.codec.word, ["ptr", "ptr", cg.codec.word, "ptr", "i32"]);
        const callee = `ptr ${this.val(body.a(i))}`;
        if ((body.subop(i) & CALLC_SPREAD) !== 0) {
          // Spread: the last argument is an array flattened into argv; rest parameters are packed by the callee's closure adapter entry
          const vals = args.map((a) => this.val(a));
          const flat = emitFlatArgv(cg, vals.slice(0, -1), vals[vals.length - 1]!);
          cg.line(`${raw} = call ${cg.codec.word} ${callFn}(ptr %iso, ${callee}, ${cg.codec.word} ${thisVal}, ptr ${flat.argv}, i32 ${flat.argc})`);
          emitStackRestore(cg, flat.stack);
        } else {
          const argv = this.argv(i, args.map((a) => this.val(a)));
          cg.line(`${raw} = call ${cg.codec.word} ${callFn}(ptr %iso, ${callee}, ${cg.codec.word} ${thisVal}, ptr ${argv}, i32 ${args.length})`);
        }
        cg.checkedResult(raw, REP_VALUE);
        return;
      }
      case OP_SEND_TABLE: {
        const sel = this.inst.module.string(body.fixOperand(i, 0));
        const args = [body.resolve(body.a(i)), ...body.listOperands(i)];
        const spread = (body.subop(i) & SEND_SPREAD) !== 0;
        const fnRef = cg.unit.useDispatch(sel, args.length - 1, sym.dispatch(sel, args.length - 1, spread), spread, this.receiver(body.a(i)));
        const raw = r >= 0 ? this.res(i) : cg.tmp();
        cg.line(`${raw} = call ${cg.codec.word} ${fnRef}(ptr %iso, ${args.map((a) => `${cg.codec.word} ${this.val(a)}`).join(", ")})`);
        cg.checkedResult(raw, REP_VALUE);
        return;
      }
      case OP_GET_TABLE: case OP_HAS_TABLE: {
        const name = this.inst.module.string(body.b(i));
        const kind = code === OP_GET_TABLE ? "get" : "has";
        const fnRef = cg.unit.useProp(kind, name, sym.prop(kind, name), this.receiver(body.a(i)));
        if (code === OP_GET_TABLE && this.readShapes(name, this.val(body.a(i)), fnRef, this.res(i))) return;
        const raw = code === OP_GET_TABLE ? this.res(i) : cg.tmp();
        cg.line(`${raw} = call ${cg.codec.word} ${fnRef}(ptr %iso, ${cg.codec.word} ${this.val(body.a(i))})`);
        cg.checkedResult(raw, REP_VALUE);
        if (code === OP_HAS_TABLE) cg.line(`${this.res(i)} = icmp eq ${cg.codec.word} ${raw}, ${cg.codec.yes}`);
        return;
      }
      case OP_SET_TABLE: {
        const name = this.inst.module.string(body.fixOperand(i, 0));
        const fnRef = cg.unit.useProp("set", name, sym.prop("set", name), this.receiver(body.a(i)));
        const st = cg.assign(`call i32 ${fnRef}(ptr %iso, ${cg.codec.word} ${this.val(body.a(i))}, ${cg.codec.word} ${this.val(body.fixOperand(i, 1))})`);
        cg.checkStatus(st);
        return;
      }
      case OP_INTRINSIC: emitIntrinsic(this, i); return;
      case OP_REP_CONV: this.repConv(i); return;
      case OP_REP_BOX: {
        if (this.pollBoxes.has(r)) return;
        const t = this.boxed(body.a(i));
        this.aliasText.set(r, t);
        return;
      }
      case OP_REP_UNBOX: {
        const boxed = this.val(body.a(i));
        if ((body.flags(i) & F_CHECKED) === 0) {
          // Unchecked unbox: the certificate at the M4 exit has checked its proof source (mir-cert-verify.gen.ts)
          if ((body.flags(i) & F_PROVEN) === 0) throw this.ice("unchecked rep.unbox without proof source");
          this.aliasText.set(r, unboxTo(cg, boxed, REP_VALUE, boxed, body.valueRep(r)));
          return;
        }
        const narrower = body.b(i);
        if (narrower >= 0) {
          const atoms = emptyAtoms();
          atoms.classes.push(this.view.canonical(this.def(narrower)));
          emitAtomsCheck(cg, boxed, atoms);
          this.aliasText.set(r, unboxTo(cg, boxed, REP_VALUE, boxed, body.valueRep(r)));
        } else {
          this.aliasText.set(r, this.checkedConversion(body.resolve(body.a(i)), r, true));
        }
        return;
      }
      case OP_RC_INC: {
        const v = body.resolve(body.a(i));
        const d = body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
        const ref = d >= 0 && body.op(d) === OP_REP_BOX && body.valueRep(body.resolve(body.a(d))) === REP_REF;
        cg.retain(this.val(v), ref);
        return;
      }
      case OP_RC_DEC: {
        // Only the old slot's storage contract can exclude a double here.
        const v = body.resolve(body.a(i));
        const d = body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
        const ref = d >= 0 && body.op(d) === OP_FIELD_GET && narrowFieldOracle(this.view)(
          this.def(body.fixOperand(d, 0)), this.inst.module.string(body.fixOperand(d, 1)), REP_REF, undefined);
        cg.release(this.val(v), ref);
        return;
      }
      default: throw this.ice(`unsupported op ${opInfo(code).name}`);
    }
  }

  /**
   * Inline fast path of array element reads: when the index is an integer in [0, length) (converting to i32 and back gives equal: NaN, fractions and negatives are not, -0 is 0),
   * Number storage loads f64 and boxes it, Value storage loads the value; everything else (out of bounds, other storage kinds) goes to lith_cg_array_get of the support unit, where the semantics live.
   */
  private arrGet(i: number): void {
    const cg = this.cg;
    const body = this.body;
    const a = this.val(body.a(i));
    const { u, inb, tid, idx } = this.arrIndex(a, body.b(i));
    const fast = cg.newLabel("aget");
    const slow = cg.newLabel("agetslow");
    const join = cg.newLabel("agetjoin");
    const rep = arrayElementRep(this.view, body.valueType(body.resolve(body.a(i))));
    // A reference array normally contains Values. If an alias supplied
    // numeric storage, the generic getter still boxes it before the guard.
    const refs = rep === REP_REF;
    const isVal = cg.assign(`icmp eq i32 ${tid}, ${TYPE_VALUE_ARRAY}`);
    const isNum = refs ? "" : cg.assign(`icmp eq i32 ${tid}, ${TYPE_NUMBER_ARRAY}`);
    const known = refs ? isVal : cg.assign(`or i1 ${isNum}, ${isVal}`);
    const ok = cg.assign(`and i1 ${known}, ${inb}`);
    cg.enterIf(ok, fast, slow);
    const ep = cg.arrayElement(a, u);
    const numeric = rep === REP_F64;
    const boxNumber = numeric || refs ? "" : cg.newLabel("agetnum");
    const raw = cg.assign(`load ${cg.codec.word}, ptr ${ep}, align ${cg.codec.align}, ${TBAA_ELEMS}`);
    let bits = raw;
    if (!refs) {
      if (!numeric) {
        cg.enterIf(isNum, boxNumber, join);
      }
      const d = cg.assign(`bitcast ${cg.codec.word} ${raw} to ${cg.codec.numberType}`);
      bits = cg.box(d, REP_F64);
      if (numeric) {
        bits = cg.assign(`select i1 ${isNum}, ${cg.codec.word} ${bits}, ${cg.codec.word} ${raw}`);
      }
    }
    const fastEnd = cg.curLabel;
    cg.line(`br label %${join}`);
    cg.startLabel(slow);
    const slowRes = cg.assign(`call ${cg.codec.word} ${cg.unit.useExternFn(CG_ARRAY_GET, cg.codec.word, ["ptr", "ptr", "double"])}(ptr ${cg.heap()}, ptr ${a}, double ${idx()})`);
    cg.continueAt(join);
    const valueEdge = refs || numeric ? "" : `[ ${raw}, %${fast} ], `;
    const fastRes = cg.assign(`phi ${cg.codec.word} ${valueEdge}[ ${bits}, %${fastEnd} ], [ ${slowRes}, %${slow} ]`);
    this.aliasText.set(body.result(i), fastRes);
  }

  /**
   * Inline fast path of array element writes: writable (not a read-only / static object) Number storage with an index in [0, length) and a number value writes f64 directly; Value storage
   * increments the new value, swaps it in and decrements the old one (inline counting); everything else
   * (append, a first non-number write that boxes in place, out of bounds and read-only that throw) goes to lith_cg_array_set.
   */
  private arrSet(i: number): void {
    const cg = this.cg;
    const body = this.body;
    const a = this.val(body.a(i));
    const v = this.val(body.fixOperand(i, 1));
    const { u, inb, tid, flags, idx } = this.arrIndex(a, body.fixOperand(i, 0));
    const fast = cg.newLabel("aset");
    const slow = cg.newLabel("asetslow");
    const join = cg.newLabel("asetjoin");
    const isNum = cg.assign(`icmp eq i32 ${tid}, ${TYPE_NUMBER_ARRAY}`);
    const w = cg.writable(flags);
    const num = cg.immediateNumber(v);
    const ok1 = cg.assign(`and i1 ${isNum}, ${w}`);
    const ok = cg.assign(`and i1 ${ok1}, ${num}`);
    const ok2 = cg.assign(`and i1 ${ok}, ${inb}`);
    const chkVal = cg.newLabel("asetchkv");
    const valStore = cg.newLabel("asetv");
    cg.line(`br i1 ${ok2}, label %${fast}, label %${chkVal}`);
    // Value storage: the same rule as replace in runtime object/mod.rs: increment the new value, swap it in, decrement the old one (counting inline; the decrement to 0
    // is still registered by lithrt_gc_release)
    cg.startLabel(chkVal);
    const isVal = cg.assign(`icmp eq i32 ${tid}, ${TYPE_VALUE_ARRAY}`);
    const vw = cg.assign(`and i1 ${isVal}, ${w}`);
    const vok2 = cg.assign(`and i1 ${vw}, ${inb}`);
    cg.enterIf(vok2, valStore, slow);
    cg.retain(v);
    const vep = cg.arrayElement(a, u);
    const old = cg.assign(`load ${cg.codec.word}, ptr ${vep}, align ${cg.codec.align}, ${TBAA_ELEMS}`);
    cg.line(`store ${cg.codec.word} ${v}, ptr ${vep}, align ${cg.codec.align}, ${TBAA_ELEMS}`);
    cg.release(old);
    cg.line(`br label %${join}`);
    cg.startLabel(fast);
    const ep = cg.arrayElement(a, u);
    if (cg.codec.narrow) {
      const d = cg.codec.unboxNumber32(cg, v, REP_F64);
      cg.line(`store float ${d}, ptr ${ep}, align 4, ${TBAA_ELEMS}`);
    } else {
      const bits = cg.assign(`sub i64 ${v}, ${i64Lit(DOUBLE_OFFSET)}`);
      cg.line(`store i64 ${bits}, ptr ${ep}, align 8, ${TBAA_ELEMS}`);
    }
    cg.line(`br label %${join}`);
    cg.startLabel(slow);
    const st = cg.assign(`call i32 ${cg.unit.useExternFn(CG_ARRAY_SET, "i32", ["ptr", "ptr", "double", cg.codec.word])}(ptr %iso, ptr ${a}, double ${idx()}, ${cg.codec.word} ${v})`);
    cg.checkStatus(st);
    cg.continueAt(join);
  }

  /**
   * Index and header of arr.get / arr.set: u = the typed GEP index, inb = it is an integer in [0, min(length, capacity)), tid / flags = type number and flags in the header, idx() = the
   * f64 index (argument of the slow path). For an integer index proven by m3-narrow-int (i64) only one unsigned bound is compared (negatives are out of bounds as unsigned too).
   */
  private arrIndex(a: string, index: number): { readonly u: string; readonly inb: string; readonly tid: string; readonly flags: string; readonly idx: () => string } {
    const cg = this.cg;
    const x = this.val(index);
    const { len, cap, flags, tid } = cg.arrayHeader(a);
    // Both reads and writes beyond the materialized prefix need the runtime.
    const short = cg.assign(`icmp ult i32 ${cap}, ${len}`);
    const live = cg.assign(`select i1 ${short}, i32 ${cap}, i32 ${len}`);
    if (this.body.valueRep(this.body.resolve(index)) === REP_I64) {
      // Reuse the unsigned bounds check’s operand. Truncating it makes GEP sign-extend
      // the low word again and can force a second induction variable in hot loops.
      const wide = cg.assign(`zext i32 ${live} to i64`);
      const inb = cg.assign(`icmp ult i64 ${x}, ${wide}`);
      return { u: `i64 ${x}`, inb, tid, flags, idx: () => cg.assign(`sitofp i64 ${x} to double`) };
    }
    const checked = cg.exactIndex(x, cg.codec.numberType, live);
    const wide = cg.assign(`zext i32 ${checked.index} to i64`);
    return { u: `i64 ${wide}`, inb: checked.inBounds, tid, flags, idx: () => cg.floatCast(x, cg.codec.numberType, "double") };
  }

  /** The argument array (`%argv<i>`, Value elements); returns its pointer text. */
  argv(i: number, values: readonly string[]): string {
    const cg = this.cg;
    const argv = `%argv${i}`;
    cg.prologue.push(`  ${argv} = alloca [${Math.max(1, values.length)} x ${cg.codec.word}], align 8`);
    values.forEach((a, k) => {
      const slot = cg.assign(`getelementptr inbounds [${Math.max(1, values.length)} x ${cg.codec.word}], ptr ${argv}, i64 0, i64 ${k}`);
      cg.line(`store ${cg.codec.word} ${a}, ptr ${slot}, align ${cg.codec.align}`);
    });
    return argv;
  }

  private globalSlot(kind: string, key: string): string {
    const cg = this.cg;
    const symbol = kind === NUM_GOFF ? sym.goff(key) : sym.goffTdz(key);
    if (cg.unit.dev) return cg.imageSlot(cg.unit.useNumber(kind, key, "", symbol));
    const off = cg.number(kind, key, "", symbol);
    return cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr ${cg.globalsBase()}, i32 ${off}`);
  }

  /**
   * alloc.stack: one static alloca in `%entry` (each execution in a loop reinitializes the same block); the header gets count STACK_SENTINEL and
   * `<typeId> | HF_STATIC`, slots get the initial values of lithrt_slot_new: ext slot null, Value slots undefined, scalar slots 0.
   */
  private allocStack(i: number): void {
    const cg = this.cg;
    const body = this.body;
    let cls: string;
    let reps: number[];
    if (body.subop(i) === STACK_SHAPE) {
      const names = this.inst.module.shapeNames(body.extra.get(shapeBase(body.a(i))));
      cls = sym.shapeKey(names);
      reps = new Array<number>(cg.unit.useShape(cls, names).slotCount).fill(REP_VALUE);
    } else {
      cls = this.def(body.a(i));
      const info = this.view.classInfo(this.view.canonical(cls));
      if (info === undefined || this.native?.classes.has(this.view.canonical(cls)) === true) throw this.ice(`alloc.stack of ${cls}: not a TS class`);
      reps = classSlotReps(this.view, info);
    }
    const tables = instTables(this.inst.func);
    if (reps.length !== body.b(i)) throw this.ice(`alloc.stack of ${cls}: ${body.b(i)} slots, the layout has ${reps.length}`);
    const layout = slotLayout(cg.codec, reps);
    const obj = `%stack${body.result(i)}`;
    cg.prologue.push(`  ${obj} = alloca [${layout.words.length + OFF_SLOTS / cg.codec.align} x ${cg.codec.word}], align 8`);
    const t = cg.number(NUM_TYID, cls, "", cg.unit.sym.tyid(cls));
    const flags = cg.tmp();
    const fp = cg.tmp();
    cg.line(`store i32 ${STACK_SENTINEL}, ptr ${obj}, align 8`);
    cg.line(`${flags} = or i32 ${t}, ${HF_STATIC}`);
    cg.line(`${fp} = getelementptr inbounds i8, ptr ${obj}, i64 ${OFF_TYPE_AND_FLAGS}`);
    cg.line(`store i32 ${flags}, ptr ${fp}, align 4`);
    reps.forEach((rep, k) => {
      const p = cg.objectSlot(obj, layout.offsets[k]!);
      const init = stackInitValue(tables, i, k);
      cg.line(`store ${rep === REP_I64 ? "i64" : cg.codec.word} ${init >= 0 ? this.val(init) : k === 0 ? VAL_NULL : rep === REP_VALUE ? cg.codec.undef : 0}, ptr ${p}, align ${cg.codec.align}, ${TBAA_SLOT}`);
    });
    this.setAlias(i, obj);
  }

  loadSlot(r: number, p: string): void {
    const cg = this.cg;
    const rep = this.body.valueRep(r);
    if (rep === REP_F64) cg.line(`%v${r} = load ${cg.codec.numberType}, ptr ${p}, align ${cg.codec.align}, ${TBAA_SLOT}`);
    else if (rep === REP_BOOL) {
      const w = cg.assign(`load i32, ptr ${p}, align 4, ${TBAA_SLOT}`);
      cg.line(`%v${r} = icmp ne i32 ${w}, 0`);
    } else cg.line(`%v${r} = load ${this.cg.codec.llType(rep)}, ptr ${p}, align ${cg.codec.align}, ${TBAA_SLOT}`);
  }

  storeSlot(v: number, p: string): void {
    const cg = this.cg;
    const rep = this.body.valueRep(this.body.resolve(v));
    if (rep === REP_F64) cg.line(`store ${cg.codec.numberType} ${this.val(v)}, ptr ${p}, align ${cg.codec.align}, ${TBAA_SLOT}`);
    else if (rep === REP_BOOL) {
      const w = cg.assign(`zext i1 ${this.val(v)} to i32`);
      cg.line(`store i32 ${w}, ptr ${p}, align 4, ${TBAA_SLOT}`);
    } else cg.line(`store ${this.cg.codec.llType(rep)} ${this.val(v)}, ptr ${p}, align ${cg.codec.align}, ${TBAA_SLOT}`);
  }

  /** rep.conv: between number representations (f64 <-> i32 / i64 / f32, i32 <-> i64). f64 -> integer truncates with saturation (the value is an exact integer by contract). */
  private repConv(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const v = body.resolve(body.a(i));
    const from = body.valueRep(v);
    const to = body.valueRep(body.result(i));
    const x = this.val(v);
    const res = this.res(i);
    const unsigned = from === REP_U32;
    const ft = this.cg.codec.llType(from);
    const tt = this.cg.codec.llType(to);
    if (ft === tt) { cg.line(`${res} = select i1 true, ${tt} ${x}, ${tt} ${x}`); return; }
    if (from === REP_F64 && (to === REP_I32 || to === REP_U32 || to === REP_I64)) {
      const op = to === REP_U32 ? "fptoui" : "fptosi";
      cg.line(`${res} = call ${tt} ${cg.unit.useExternFn(`llvm.${op}.sat.${tt}.${cg.codec.floatSuffix}`, tt, [ft])}(${ft} ${x})`);
    } else if ((from === REP_I32 || from === REP_U32 || from === REP_I64) && (to === REP_F64 || to === REP_F32)) cg.line(`${res} = ${unsigned ? "uitofp" : "sitofp"} ${ft} ${x} to ${tt}`);
    else if (from === REP_F32 && to === REP_F64) cg.line(`${res} = fpext float ${x} to double`);
    else if (from === REP_F64 && to === REP_F32) cg.line(`${res} = fptrunc double ${x} to float`);
    else if ((from === REP_I32 || from === REP_U32) && to === REP_I64) cg.line(`${res} = ${unsigned ? "zext" : "sext"} i32 ${x} to i64`);
    else if (from === REP_I64 && (to === REP_I32 || to === REP_U32)) cg.line(`${res} = trunc i64 ${x} to i32`);
    else if (from === REP_F32 && (to === REP_I32 || to === REP_U32 || to === REP_I64)) {
      const op = to === REP_U32 ? "fptoui" : "fptosi";
      cg.line(`${res} = call ${tt} ${cg.unit.useExternFn(`llvm.${op}.sat.${tt}.f32`, tt, ["float"])}(float ${x})`);
    } else throw this.ice(`rep.conv ${from} -> ${to}`);
  }

  private numUnop(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const sub = body.subop(i);
    if (sub === UOP_POS) {
      const v = body.resolve(body.a(i));
      if (body.valueRep(v) !== REP_VALUE) {
        this.aliasText.set(body.result(i), this.val(v));
        return;
      }
      const r = body.result(i);
      const slot = `%num${r}`;
      cg.prologue.push(`  ${slot} = alloca double, align 8`);
      const ok = cg.assign(`call zeroext i1 ${cg.unit.useExternFn(CG_TO_NUMBER, "zeroext i1", [cg.codec.word, "ptr"])}(${cg.codec.word} ${this.val(v)}, ptr ${slot})`);
      cg.failIf(cg.assign(`xor i1 ${ok}, true`), CG_TO_NUMBER, undefined, TYPE_MISMATCH_REASON);
      const d = cg.assign(`load double, ptr ${slot}, align 8`);
      if (cg.codec.numberType === "double") this.aliasText.set(r, d);
      else cg.line(`${this.res(i)} = fptrunc double ${d} to ${cg.codec.numberType}`);
      return;
    }
    const int = body.valueRep(body.result(i)) === REP_I64;
    if (sub === UOP_NEG) {
      if (int) cg.line(`${this.res(i)} = sub nsw i64 0, ${this.val(body.a(i))}`);
      else cg.line(`${this.res(i)} = fneg ${cg.codec.numberType} ${this.val(body.a(i))}`);
      return;
    }
    if (sub === UOP_BIT_NOT) {
      const x = this.int32Operand(body.a(i));
      const n = cg.assign(`xor i32 ${x}, -1`);
      cg.line(`${this.res(i)} = ${int ? "sext i32" : "sitofp i32"} ${n} to ${int ? "i64" : cg.codec.numberType}`);
      return;
    }
    throw this.ice(`num.unop ${sub}`);
  }

  private numBinop(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const sub = body.subop(i);
    const l = this.val(body.a(i));
    const r = this.val(body.b(i));
    if (body.valueRep(body.result(i)) === REP_I64) {
      // Integer operations proven by m3-narrow-int: results are in [-2^53, 2^53] and not -0, bit for bit equal to f64; both sides of `%` are proven non-negative / positive
      const op = INT_BINOP.get(sub);
      if (op !== undefined && (body.flags(i) & F_SAT53) !== 0) {
        // `x ± 1` is clamped at ±2^53 (f64 rounding, F_SAT53 in ops.ts)
        const t = cg.assign(`${op} i64 ${l}, ${r}`);
        const u = cg.assign(`call i64 ${cg.unit.useExternFn("llvm.smin.i64", "i64", ["i64", "i64"])}(i64 ${t}, i64 ${2 ** 53})`);
        cg.line(`${this.res(i)} = call i64 ${cg.unit.useExternFn("llvm.smax.i64", "i64", ["i64", "i64"])}(i64 ${u}, i64 ${-(2 ** 53)})`);
        return;
      }
      if (op !== undefined) { cg.line(`${this.res(i)} = ${op} i64 ${l}, ${r}`); return; }
    }
    if (sub === BOP_DIV) { this.aliasText.set(body.result(i), cg.fdiv(cg.codec.numberType, l, r)); return; }
    if (sub === BOP_MOD) { this.aliasText.set(body.result(i), this.numMod(l, r)); return; }
    const op = BINOP.get(sub);
    if (op !== undefined) { cg.line(`${this.res(i)} = ${op} ${cg.codec.numberType} ${l}, ${r}`); return; }
    if (sub === BOP_EXP && cg.codec.narrow) {
      const pow = cg.assign(`call float ${cg.unit.useExternFn("llvm.pow.f32", "float", ["float", "float"])}(float ${l}, float ${r})`);
      const absBase = cg.assign(`call float ${cg.unit.useExternFn("llvm.fabs.f32", "float", ["float"])}(float ${l})`);
      const unitBase = cg.assign(`fcmp oeq float ${absBase}, 1.0`);
      const expNan = cg.assign(`fcmp uno float ${r}, 0.0`);
      const expDiff = cg.assign(`fsub float ${r}, ${r}`);
      const expNonFinite = cg.assign(`fcmp uno float ${expDiff}, 0.0`);
      const unitNonFinite = cg.assign(`and i1 ${unitBase}, ${expNonFinite}`);
      const forceNan = cg.assign(`or i1 ${expNan}, ${unitNonFinite}`);
      const nan = cg.assign(`bitcast i32 ${F32_CANONICAL_NAN} to float`);
      cg.line(`${this.res(i)} = select i1 ${forceNan}, float ${nan}, float ${pow}`);
      return;
    }
    if (sub === BOP_EXP) { cg.line(`${this.res(i)} = call double ${cg.unit.useRt("lithrt_math_pow")}(double ${l}, double ${r})`); return; }
    const bit = BITOP.get(sub);
    if (bit === undefined) throw this.ice(`num.binop ${sub}`);
    const a = this.int32Operand(body.a(i));
    let b = this.int32Operand(body.b(i));
    if (sub === BOP_SHL || sub === BOP_SHR || sub === BOP_USHR) {
      const m = cg.assign(`and i32 ${b}, 31`);
      b = m;
    }
    const x = cg.assign(`${bit} i32 ${a}, ${b}`);
    const to = body.valueRep(body.result(i)) === REP_I64 ? "i64" : cg.codec.numberType;
    const ext = to === "i64" ? (sub === BOP_USHR ? "zext" : "sext") : sub === BOP_USHR ? "uitofp" : "sitofp";
    cg.line(`${this.res(i)} = ${ext} i32 ${x} to ${to}`);
  }

  /** Bit operation operands take ToInt32: integer representations (i32 / MTY_INT i64) take the low 32 bits directly, f64 goes through toInt32. */
  private int32Operand(v0: number): string {
    const v = this.body.resolve(v0);
    const rep = this.body.valueRep(v);
    if (rep === REP_I32 || rep === REP_U32) return this.val(v);
    if (rep !== REP_I64) return this.cg.toInt32(this.val(v));
    const t = this.cg.tmp();
    this.cg.line(`${t} = trunc i64 ${this.val(v)} to i32`);
    return t;
  }

  /**
   * `l % r`: with both sides integers exact in i32 and r neither 0 nor -1, srem (the JS remainder takes the sign of the dividend, as srem; a result 0 with a negative l
   * (including -0) is -0); otherwise (fractions, NaN, ±∞, beyond i32, r 0 / -1) frem (fmod, which is JS %).
   */
  private numMod(l: string, r: string): string {
    const cg = this.cg;
    if (cg.codec.narrow) {
      return cg.assign(`frem float ${l}, ${r}`);
    }
    const t = (): string => cg.tmp();
    const [li, lb, lok, ri, rb, rok, both, r0, rm1, rbad, ok, q, qz, neg, negz, qd, fast, slow, res] =
      [t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t(), t()];
    const intLbl = cg.newLabel("modint");
    const slowLbl = cg.newLabel("modslow");
    const join = cg.newLabel("modjoin");
    const sat = cg.unit.useExternFn("llvm.fptosi.sat.i32.f64", "i32", ["double"]);
    cg.line(`${li} = call i32 ${sat}(double ${l})`);
    cg.line(`${lb} = sitofp i32 ${li} to double`);
    cg.line(`${lok} = fcmp oeq double ${lb}, ${l}`);
    cg.line(`${ri} = call i32 ${sat}(double ${r})`);
    cg.line(`${rb} = sitofp i32 ${ri} to double`);
    cg.line(`${rok} = fcmp oeq double ${rb}, ${r}`);
    cg.line(`${both} = and i1 ${lok}, ${rok}`);
    cg.line(`${r0} = icmp eq i32 ${ri}, 0`);
    cg.line(`${rm1} = icmp eq i32 ${ri}, -1`);
    cg.line(`${rbad} = or i1 ${r0}, ${rm1}`);
    cg.line(`${ok} = select i1 ${rbad}, i1 false, i1 ${both}`);
    cg.line(`br i1 ${ok}, label %${intLbl}, label %${slowLbl}`);
    cg.startLabel(slowLbl);
    cg.line(`${slow} = frem double ${l}, ${r}`);
    cg.line(`br label %${join}`);
    cg.startLabel(intLbl);
    cg.line(`${q} = srem i32 ${li}, ${ri}`);
    cg.line(`${qz} = icmp eq i32 ${q}, 0`);
    const lbits = cg.assign(`bitcast double ${l} to i64`);
    cg.line(`${neg} = icmp slt i64 ${lbits}, ${i64Lit(0n)}`);
    cg.line(`${negz} = and i1 ${qz}, ${neg}`);
    cg.line(`${qd} = sitofp i32 ${q} to double`);
    cg.line(`${fast} = select i1 ${negz}, double -0.0, double ${qd}`);
    cg.continueAt(join);
    cg.line(`${res} = phi double [ ${slow}, %${slowLbl} ], [ ${fast}, %${intLbl} ]`);
    return res;
  }

  private strictEq(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const l = body.resolve(body.a(i));
    const rgt = body.resolve(body.b(i));
    const rep = body.valueRep(l);
    const ne = body.subop(i) === BOP_NE;
    if (body.subop(i) !== BOP_EQ && !ne) throw this.ice(`strict.eq subop ${body.subop(i)}`);
    if (rep === REP_F64) { cg.line(`${this.res(i)} = fcmp ${ne ? "une" : "oeq"} ${cg.codec.numberType} ${this.val(l)}, ${this.val(rgt)}`); return; }
    if (rep === REP_BOOL) { cg.line(`${this.res(i)} = icmp ${ne ? "ne" : "eq"} i1 ${this.val(l)}, ${this.val(rgt)}`); return; }
    if (rep === REP_I64 || rep === REP_I32 || rep === REP_U32) { cg.line(`${this.res(i)} = icmp ${ne ? "ne" : "eq"} ${cg.codec.llType(rep)} ${this.val(l)}, ${this.val(rgt)}`); return; }
    const eq = ne ? cg.tmp() : this.res(i);
    if (rep === REP_REF) cg.line(`${eq} = call zeroext i1 ${cg.unit.useRt("lithrt_string_equals")}(ptr ${cg.heap()}, ptr ${this.val(l)}, ptr ${this.val(rgt)})`);
    else this.valueStrictEq(eq, this.val(l), this.val(rgt));
    if (ne) cg.line(`${this.res(i)} = xor i1 ${eq}, true`);
  }

  /**
   * `===` of two Values: two numbers compare as f64 (NaN and ±0 per IEEE); otherwise equal bits are equal, and different bits with one side not a
   * heap pointer (null / undefined / boolean / number against anything else) are unequal; only two different heap pointers (strings and bigint compare by value) call lithrt_value_strict_equals.
   */
  private valueStrictEq(out: string, a: string, b: string): void {
    const cg = this.cg;
    if (cg.codec.narrow) {
      cg.line(`${out} = call zeroext i1 ${cg.unit.useRt("lithrt_value_strict_equals")}(ptr ${cg.heap()}, i32 ${a}, i32 ${b})`);
      return;
    }
    const numL = cg.newLabel("seqnum");
    const othL = cg.newLabel("seqoth");
    const slowL = cg.newLabel("seqslow");
    const join = cg.newLabel("seqjoin");
    const na = cg.immediateNumber(a);
    const nb = cg.immediateNumber(b);
    const both = cg.assign(`and i1 ${na}, ${nb}`);
    cg.enterIf(both, numL, othL);
    const da = cg.unboxNumber(a);
    const db = cg.unboxNumber(b);
    const rnum = cg.assign(`fcmp oeq double ${da}, ${db}`);
    cg.line(`br label %${join}`);
    cg.startLabel(othL);
    const same = cg.assign(`icmp eq i64 ${a}, ${b}`);
    const isHeap = (value: string): string => {
      const delta = cg.assign(`sub i64 ${value}, ${i64Lit(HEAP_REF_MIN)}`);
      return cg.assign(`icmp ult i64 ${delta}, ${i64Lit(DOUBLE_OFFSET - HEAP_REF_MIN)}`);
    };
    const ha = isHeap(a), hb = isHeap(b);
    const heaps = cg.assign(`and i1 ${ha}, ${hb}`);
    // Equal bits -> equal; different bits and at least one not a heap pointer -> unequal; two different heap pointers -> runtime
    const decide = cg.assign(`xor i1 ${heaps}, true`);
    const fin = cg.assign(`or i1 ${same}, ${decide}`);
    cg.line(`br i1 ${fin}, label %${join}, label %${slowL}`);
    cg.startLabel(slowL);
    const rslow = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_value_strict_equals")}(ptr ${cg.heap()}, i64 ${a}, i64 ${b})`);
    cg.continueAt(join);
    cg.line(`${out} = phi i1 [ ${rnum}, %${numL} ], [ ${same}, %${othL} ], [ ${rslow}, %${slowL} ]`);
  }

  private truthy(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const v = body.resolve(body.a(i));
    const rep = body.valueRep(v);
    if (rep === REP_BOOL) { this.aliasText.set(body.result(i), this.val(v)); return; }
    if (rep === REP_F64) { cg.line(`${this.res(i)} = fcmp one ${cg.codec.numberType} ${this.val(v)}, 0.0`); return; }
    if (rep === REP_I64) { cg.line(`${this.res(i)} = icmp ne i64 ${this.val(v)}, ${i64Lit(0n)}`); return; }
    if (rep === REP_I32 || rep === REP_U32) { cg.line(`${this.res(i)} = icmp ne i32 ${this.val(v)}, 0`); return; }
    let boxed = this.val(v);
    if (rep === REP_REF) {
      const type = this.view.types.getType(body.valueType(v));
      if (type?.tag === TY_CLASS || type?.tag === TY_ARRAY || type?.tag === TY_TUPLE || type?.tag === TY_FUNC ||
          type?.tag === TY_BOX || type?.tag === TY_OBJECT_KW ||
          (type?.tag === TY_OBJECT && (type.callSignatures.length > 0 || type.constructSignatures.length > 0))) {
        this.aliasText.set(body.result(i), "true");
        return;
      }
      boxed = cg.box(boxed, REP_REF);
    }
    if (cg.codec.narrow) {
      cg.line(`${this.res(i)} = call zeroext i1 ${cg.unit.useRt("lithrt_value_truthy")}(i32 ${boxed})`);
      return;
    }
    // Numbers and immediates inline, only heap objects call lithrt_value_truthy: boxed
    // booleans / numbers fold back to the original value in LLVM
    const numL = cg.newLabel("truthyn");
    const notNum = cg.newLabel("truthyx");
    const objL = cg.newLabel("truthyo");
    const join = cg.newLabel("truthyj");
    cg.enterIf(cg.immediateNumber(boxed), numL, notNum);
    const d = cg.unboxNumber(boxed);
    const numT = cg.assign(`fcmp one double ${d}, 0.0`);
    cg.line(`br label %${join}`);
    cg.startLabel(notNum);
    const isRef = cg.assign(`icmp uge i64 ${boxed}, ${i64Lit(HEAP_REF_MIN)}`);
    const special = cg.assign(`icmp eq i64 ${boxed}, ${i64Lit(VAL_TRUE)}`);
    cg.enterIf(isRef, objL, join);
    const objT = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_value_truthy")}(i64 ${boxed})`);
    cg.continueAt(join);
    const res = cg.assign(`phi i1 [ ${numT}, %${numL} ], [ ${special}, %${notNum} ], [ ${objT}, %${objL} ]`);
    this.aliasText.set(body.result(i), res);
  }

  private typeofOp(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const v = body.resolve(body.a(i));
    const rep = body.valueRep(v);
    if (rep === REP_F64 || rep === REP_F32 || rep === REP_I32 || rep === REP_U32) { this.setAlias(i, cg.unit.strConst("number")); return; }
    if (rep === REP_BOOL) { this.setAlias(i, cg.unit.strConst("boolean")); return; }
    if (rep === REP_REF && classOf(this.view.types, body.valueType(v)) === CLS_STRING) { this.setAlias(i, cg.unit.strConst("string")); return; }
    cg.line(`${this.res(i)} = call ptr ${cg.unit.useExternFn(CG_TYPEOF, "ptr", ["ptr", cg.codec.word])}(ptr ${cg.heap()}, ${cg.codec.word} ${this.boxed(v)})`);
  }

  private coerceString(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const v = body.resolve(body.a(i));
    const rep = body.valueRep(v);
    // The integer formatter takes inline limbs. A zero high limb and the
    // zero-extended word represent every u32 exactly, even on f32 targets.
    if (rep === REP_U32) {
      const lo = cg.assign(`zext i32 ${this.val(v)} to i64`);
      cg.allocChecked(this.res(i), `call ptr ${cg.unit.useRt("lithrt_bigint_to_string")}(ptr ${cg.heap()}, i64 ${lo}, i64 0, i32 10, i32 ${BIRTH_REGISTER_ZCT})`);
    } else if (rep === REP_F64) cg.allocChecked(this.res(i), `call ptr ${cg.unit.useRt("lithrt_number_to_string")}(ptr ${cg.heap()}, double ${cg.floatCast(this.val(v), cg.codec.numberType, "double")}, i32 10, i32 ${BIRTH_REGISTER_ZCT})`);
    else if (rep === REP_REF && classOf(this.view.types, body.valueType(v)) === CLS_STRING) this.aliasText.set(body.result(i), this.val(v));
    else if (rep === REP_BOOL) cg.line(`${this.res(i)} = select i1 ${this.val(v)}, ptr ${cg.unit.strConst("true")}, ptr ${cg.unit.strConst("false")}`);
    else {
      cg.line(`${this.res(i)} = call ptr ${cg.unit.useExternFn(CG_TO_STRING, "ptr", ["ptr", cg.codec.word])}(ptr ${cg.heap()}, ${cg.codec.word} ${this.boxed(v)})`);
      cg.failIf(cg.assign(`icmp eq ptr ${this.res(i)}, null`), CG_TO_STRING, undefined, TYPE_MISMATCH_REASON);
    }
  }

  /** The runtime returns null when a concatenation result is longer than u32: RangeError, never use the null pointer as a string. */
  // A bounded sum cannot overflow. Empty segments use concat_n to retain
  // its single-nonempty-input identity and allocation behavior.
  private shortJoin(parts: readonly number[]) {
    const cg = this.cg;
    let size = "0", ok = "true";
    const pieces = parts.map(v => {
      const str = this.val(v);
      const tid = cg.assign(`and i32 ${cg.typeFlags(str)}, ${TYPE_ID_MASK | HF_SHARED_ASCII}`);
      const ascii = cg.assign(`icmp eq i32 ${tid}, ${TYPE_ASCII_STRING}`);
      const len = cg.stringLength(str);
      const last = cg.assign(`sub i32 ${len}, 1`);
      const short = cg.assign(`icmp ult i32 ${last}, 64`);
      ok = cg.assign(`and i1 ${ok}, ${cg.assign(`and i1 ${short}, ${ascii}`)}`);
      const offset = size;
      size = cg.assign(`add i32 ${size}, ${len}`);
      return { str, len, offset };
    });
    const slow = cg.newLabel("longJoin"), done = cg.newLabel("joined");
    cg.enterIf(ok, cg.newLabel("shortJoin"), slow);
    const value = cg.assign(`call ptr ${cg.unit.useRt("lithrt_string_alloc_ascii")}(ptr ${cg.heap()}, i32 ${size}, i32 ${BIRTH_REGISTER_ZCT})`);
    this.stringLengthGuard(value);
    const copy = cg.unit.useExternFn("llvm.memcpy.p0.p0.i64", "void", ["ptr", "ptr", "i64", "i1"]);
    const data = (str: string, offset: string) => cg.assign(`getelementptr inbounds ${LL_ASCII_STRING}, ptr ${str}, i32 0, i32 ${ASCII_STRING_BYTES_FIELD}, i32 ${offset}`);
    for (const { str, len, offset } of pieces) {
      const count = cg.assign(`zext i32 ${len} to i64`);
      cg.line(`call void ${copy}(ptr ${data(value, offset)}, ptr ${data(str, "0")}, i64 ${count}, i1 false)`);
    }
    const end = cg.curLabel;
    cg.line(`br label %${done}`);
    cg.startLabel(slow);
    return { value, end, done };
  }

  private stringLengthGuard(p: string): void {
    const ok = this.cg.tmp();
    this.cg.line(`${ok} = icmp ne ptr ${p}, null`);
    this.cg.guard(ok, RAISE_RANGE_ERROR, "RangeError: Invalid string length");
  }

  /**
   * convert.check (`as C`, `x!`, `unknown -> T`, user type predicates):
   * Value -> narrow representation is a checked unbox (R1 / R1'); pointer -> concrete class checks the preorder interval, string / array / function check the tag (skipped when the source type
   * is already of that kind); a Value target without null / undefined checks for nullish (`x!`). Other same-representation conversions are copies.
   */
  private convertCheck(i: number): void {
    const body = this.body;
    const v = body.resolve(body.a(i));
    const r = body.result(i);
    this.aliasText.set(r, this.checkedConversion(v, r));
  }

  /** `held`: an implicit unboxing, which asks less than a conversion of the program (m5-type-check heldAtoms). */
  private checkedConversion(v: number, r: number, held = false): string {
    const body = this.body;
    const cg = this.cg;
    const from = body.valueRep(v);
    const to = body.valueRep(r);
    // A type parameter that is `void` here asks as little as a written `void` (m1-lower-hir.ts check)
    const target = argumentType(this.view.types, body.valueType(r));
    // Identical machine representations need no conversion; scalar literals still need their exact guard.
    if (from === to && isMachineRep(from)) return this.val(v);
    if (from !== REP_VALUE && from !== REP_REF) {
      // Check boxed scalars with the same target guard as a dynamically represented source.
      const boxed = cg.box(this.val(v), from);
      return emitTypeCheckAndUnbox(cg, this.view.types, boxed, REP_VALUE, target, to);
    }
    return emitTypeCheckAndUnbox(cg, this.view.types, this.val(v), from, target, to, false, held);
  }

  private closureMake(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const target = this.view.canonical(this.def(body.a(i)));
    const caps = body.listOperands(i);
    cg.unit.useClosureType(target, caps.length);
    const t = cg.number(NUM_TYID, target, "", cg.unit.sym.tyid(target));

    const c = this.res(i);
    cg.allocChecked(c, `call ptr ${cg.unit.useRt("lithrt_gc_alloc")}(ptr %iso, i32 ${t}, i32 ${CLOSURE_PREFIX_SLOTS + caps.length}, i32 ${body.fixOperand(i, 0)})`);
    const thunk = cg.unit.useExternFn(cg.unit.sym.cthunk(target, "default"), cg.codec.word, ["ptr", "ptr", cg.codec.word, "ptr", "i32"]);
    const cp = cg.assign(`getelementptr inbounds i8, ptr ${c}, i64 ${OFF_CLOSURE_CODE}`);
    cg.line(`store ptr ${thunk}, ptr ${cp}, align ${cg.codec.align}`);
    const ext = cg.assign(`getelementptr inbounds i8, ptr ${c}, i64 ${cg.codec.layout.OFF_CLOSURE_EXT}`);
    cg.line(`store ${cg.codec.word} 0, ptr ${ext}, align ${cg.codec.align}`);
    caps.forEach((v, k) => {
      const p = cg.closureSlot(c, k);
      cg.line(`store ${cg.codec.word} ${this.val(v)}, ptr ${p}, align ${cg.codec.align}`);
    });
  }

  private arrNew(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const storage = arrayStorage(this.view, body.a(i));
    const birth = body.fixOperand(i, 0);
    const elems = body.listOperands(i);
    const packed = body.literalLength(i);
    if (packed && (storage.rep !== REP_F64 || elems.length)) throw this.ice("invalid f64 literal storage");
    const a = this.res(i);
    cg.allocChecked(a, `call ptr ${cg.unit.useRt("lithrt_array_new")}(ptr ${cg.heap()}, i32 ${storage.kind}, i32 ${packed || elems.length}, i32 ${birth})`);
    if (!packed && elems.length === 0) return;
    if (storage.rep === REP_VALUE) {
      elems.forEach((e, k) => {
        // In bounds of the array just allocated: a nonzero status is a runtime contract violation, terminal like the allocation.
        const st = cg.assign(`call i32 ${cg.unit.useRt("lithrt_array_set_value")}(ptr ${cg.heap()}, ptr ${a}, i32 ${k}, ${cg.codec.word} ${this.val(e)})`);
        cg.terminalIf(cg.assign(`icmp ne i32 ${st}, ${STATUS_OK}`), "lith_trap_array_init", "array literal initialization failed");
      });
      return;
    }
    // The runtime does not initialize elements of non-Value arrays; fill them all here
    const data = cg.arrayData(a);
    if (packed) return this.initNumbers(i, a, data, packed);
    elems.forEach((e, k) => {
      const p = cg.assign(`getelementptr inbounds ${cg.codec.numberType}, ptr ${data}, i64 ${k}`);
      cg.line(`store ${cg.codec.numberType} ${this.val(e)}, ptr ${p}, align ${cg.codec.align}`);
    });
  }

  private initNumbers(i: number, array: string, data: string, length: number): void {
    const cg = this.cg;
    const first = this.body.literalBits(i, 0);
    let uniform = true;
    let nonzero = 0;
    for (let k = 0; k < length; k++) {
      const { lo, hi } = this.body.literalBits(i, k);
      if (lo !== first.lo || hi !== first.hi) uniform = false;
      if ((lo | hi) !== 0) nonzero++;
    }
    if (uniform && !cg.codec.narrow && nonzero > 0) {
      const fill = cg.unit.useRt("lithrt_array_fill_number");
      const st = cg.assign(`call i32 ${fill}(ptr ${cg.heap()}, ptr ${array}, double ${f64Hex(first.lo, first.hi)}, i32 0, i32 ${length})`);
      cg.terminalIf(cg.assign(`icmp ne i32 ${st}, ${STATUS_OK}`), "lith_trap_array_init", "array literal initialization failed");
      return;
    }

    // Bound code growth even for huge tables. Only all-zero bits may be omitted (-0 is a store).
    if (nonzero <= Math.min(32, length / 8)) {
      const clear = cg.unit.useExternFn("llvm.memset.p0.i64", "void", ["ptr", "i8", "i64", "i1"]);
      cg.line(`call void ${clear}(ptr align ${cg.codec.align} ${data}, i8 0, i64 ${length * cg.codec.align}, i1 false)`);
      if (nonzero === 0) return;
      for (let k = 0; k < length; k++) {
        const { lo, hi } = this.body.literalBits(i, k);
        if ((lo | hi) === 0) continue;
        const p = cg.assign(`getelementptr inbounds ${cg.codec.numberType}, ptr ${data}, i64 ${k}`);
        cg.line(`store ${cg.codec.numberType} ${cg.numberHex(lo, hi)}, ptr ${p}, align ${cg.codec.align}`);
      }
      return;
    }

    const values: string[] = [];
    for (let k = 0; k < length; k++) {
      const { lo, hi } = this.body.literalBits(i, k);
      values.push(`${cg.codec.numberType} ${cg.numberHex(lo, hi)}`);
    }
    const template = cg.unit.numberTemplate(values);
    const copy = cg.unit.useExternFn("llvm.memcpy.p0.p0.i64", "void", ["ptr", "ptr", "i64", "i1"]);
    cg.line(`call void ${copy}(ptr align ${cg.codec.align} ${data}, ptr align ${cg.codec.align} ${template}, i64 ${length * cg.codec.align}, i1 false)`);
  }

  private readShapes(name: string, self: string, fallback: string, result: string): boolean {
    const cg = this.cg, numbering = cg.unit.numbering;
    const numeric = numbering?.numericReads.get(name);
    const group = numeric && numeric.keys.length >= 2 ? numeric : cg.unit.shapeReads.get(name);
    if (!numbering || !group || group.keys.length < 2) return false;
    const check = cg.newLabel("shapeCheck"), hit = cg.newLabel("shapeHit");
    const slow = cg.newLabel("shapeMiss"), done = cg.newLabel("shapeDone");
    const word = cg.codec.word;
    cg.enterIf(cg.codec.isHeap(cg, self), check, slow);
    const obj = cg.assign(`inttoptr ${word} ${self} to ptr`);
    const type = cg.typeId(obj);
    const cases = group.keys.map(key => `i32 ${numbering.typeId(key)}, label %${hit}`);
    cg.line(`switch i32 ${type}, label %${slow} [ ${cases.join(" ")} ]`);
    cg.startLabel(hit);
    const slot = cg.objectSlot(obj, group.slot);
    const value = group === numeric
      ? cg.box(cg.assign(`load ${cg.codec.numberType}, ptr ${slot}, align ${cg.codec.align}`), REP_F64)
      : cg.assign(`load ${word}, ptr ${slot}, align ${cg.codec.align}`);
    const fast = cg.curLabel;
    if (group === numeric) {
      cg.line(`br label %${done}`);
      cg.startLabel(slow);
    } else {
      // Deleted or re-added keys need the original extension-table lookup.
      cg.enterIf(cg.assign(`icmp eq ${word} ${value}, ${cg.codec.hole}`), slow, done);
    }
    const raw = cg.assign(`call ${word} ${fallback}(ptr %iso, ${word} ${self})`);
    cg.checkedResult(raw, REP_VALUE);
    const from = cg.curLabel;
    cg.continueAt(done);
    cg.line(`${result} = phi ${word} [ ${value}, %${fast} ], [ ${raw}, %${from} ]`);
    return true;
  }

  // F_CALLEE_PROVEN only proves callability. Require the actual allocation
  // as a unique witness and scalar arguments that already pass the thunk's
  // type checks. The existing typed entry receives the closure as %env.
  private callCaptured(i: number, args: readonly number[], preds: ReadonlyMap<number, readonly number[]>): boolean {
    const body = this.body, cg = this.cg;
    const closure = body.resolve(body.a(i));
    if (body.valueKind(closure) !== VK_INST) return false;
    const make = body.valueDef(closure);
    let target: string | undefined;
    if (body.op(make) === OP_CLOSURE_MAKE) {
      target = this.view.canonical(this.def(body.a(make)));
    } else if (cg.unit.numbering && body.valueRep(closure) === REP_REF &&
        ((body.op(make) === OP_REP_UNBOX && (body.flags(make) & F_CHECKED)) ||
         (body.op(make) === OP_CONVERT_CHECK && isPureCallableGuard(this.view.types, body.valueType(closure))))) {
      // Scalar replacement of a small array can select different closure
      // objects with the same code. Both checks reject
      // the out-of-bounds undefined arm. Keep the selected environment.
      const source = body.resolve(body.a(make));
      if (body.valueKind(source) !== VK_BLOCK_PARAM) return false;
      const block = body.valueDef(source);
      const pos = body.blockParams(block).indexOf(source);
      if (pos < 0 || body.handlerBlocks().has(block)) return false;
      for (const pred of preds.get(block) ?? []) for (const edge of body.edges(pred)) {
        if (edge.target !== block) continue;
        const v = body.resolve(edge.args[pos]!);
        if (body.valueKind(v) !== VK_INST) return false;
        const box = body.valueDef(v);
        if (body.op(box) === OP_CONST_UNDEF) continue;
        if (body.op(box) !== OP_REP_BOX) return false;
        const ref = body.resolve(body.a(box));
        if (body.valueKind(ref) !== VK_INST || body.op(body.valueDef(ref)) !== OP_CLOSURE_MAKE) return false;
        const key = this.view.canonical(this.def(body.a(body.valueDef(ref))));
        if (target !== undefined && target !== key) return false;
        target = key;
      }
    }
    if (target === undefined) return false;
    const fn = envFuncDefsOf(this.view, this.inst.module).get(target);
    if (!fn || fn.hasSelf || fn.coroStep || fn.params.length !== args.length) return false;
    const sig = calleeSig(this.view, target, fn);
    const params = funcSigOf(this.view.types, this.view.decl(target)!.type)?.params;
    if (!params || params.length !== args.length || sig.params.length !== args.length) return false;
    const inputs: string[] = []; // detour-ok: typed call operands in source order
    for (let k = 0; k < args.length; k++) {
      const p = params[k]!, v = body.resolve(args[k]!);
      if (p.optional || p.rest || body.valueKind(v) !== VK_INST) return false;
      const box = body.valueDef(v);
      if (body.op(box) !== OP_REP_BOX) return false;
      const a = body.resolve(body.a(box)), rep = body.valueRep(a);
      if (rep !== sig.params[k] || (rep !== REP_F64 && rep !== REP_BOOL) ||
          !(rep === REP_F64 ? atomsOf(this.view.types, p.type).num : atomsOf(this.view.types, p.type).bool)) return false;
      inputs.push(`${cg.codec.llType(rep)} ${this.val(a)}`);
    }
    const decl = cg.codec.directDecl(sig);
    const ref = cg.unit.useExternFn(cg.unit.sym.fn(target), decl.ret, directParams(sig, true, cg));
    const operands = ["ptr %iso", `ptr ${this.val(closure)}`, ...inputs];
    const raw = cg.assign(`call ${decl.ret} ${ref}(${operands.join(", ")})`);
    const out = cg.checkedResult(raw, sig.ret);
    const r = body.result(i);
    if (r >= 0) this.aliasText.set(r, sig.ret === REP_VOID ? cg.codec.undef : sig.ret === REP_VALUE ? out : cg.box(out, sig.ret));
    return true;
  }

  private call(i: number): void {
    const body = this.body;
    const cg = this.cg;
    const callee = this.view.canonical(this.def(body.a(i)));
    if (envFuncDefsOf(this.view, this.inst.module).has(callee)) {
      throw this.ice(`direct call to ${callee}, which captures an environment (only callable through its closure)`);
    }
    const sig = calleeSig(this.view, callee);
    const args = body.listOperands(i);
    const calleeDecl = this.view.decl(callee);
    if (calleeDecl?.moduleKey === RT_BINDINGS_MODULE) {
      const { name, symbol, sig: targetSig } = runtimeCall(this.view, body, callee, args, sig);
      const rt = cg.unit.rtTable;
      const entry = symbol !== undefined ? rt?.bySymbol.get(symbol) : rt?.byManaged.get(name);
      if (entry === undefined) throw this.ice(`lith:internal:runtime ${name}: no such lithrt_* entry in liblith.a's AbiManifestV1${rt === undefined ? " (no entries table)" : ""}`);
      const fsig = funcSigOf(this.view.types, calleeDecl.type);
      const out = emitRtCall(this, entry, targetSig, fsig?.ret ?? 0, fsig?.params ?? [], args.map((a) => this.val(a)));
      const r = body.result(i);
      if (r >= 0) this.aliasText.set(r, out);
      return;
    }
    const decl = cg.codec.directDecl(sig);
    if (cg.unit.scalarLeaves.has(callee)) {
      const type = cg.codec.numberType;
      const ref = llGlobal(cg.unit.sym.fn(callee) + ".scalar");
      const scalar = cg.assign(`call ${type} ${ref}(${args.map(a => `${type} ${this.val(a)}`).join(", ")})`);
      if (body.result(i) >= 0) this.aliasText.set(body.result(i), scalar);
      return;
    }
    const fnRef = cg.unit.useExternFn(cg.unit.sym.fn(callee), decl.ret, decl.params);
    const raw = cg.assign(`call ${decl.ret} ${fnRef}(ptr %iso${args.map((a, k) => `, ${decl.params[k + 1]} ${this.val(a)}`).join("")})`);
    const out = cg.checkedResult(raw, sig.ret);
    const r = body.result(i);
    if (r >= 0) this.aliasText.set(r, out);
  }
}


/** Location indices refer to lexical values only. Neither guard operands nor
 * additional liveness roots acquire a source name or a writable home. */
function forBindings(body: MirInstance["func"]["body"], site: number, visit: (id: number, name: string, operand: number, guard: number) => void): void {
  const locations = body.debugLocations!.get(site)!;
  for (let s = body.debugScopes!.get(site); s; s = s.parent) {
    for (const id of s.bindings) {
      const loc = locations.get(id);
      visit(id, body.debugOrigins!.get(id)!.name, loc?.operand ?? -1, loc?.guard ?? -1);
    }
  }
}

/** Shared by the module registration packet and the read-only image. A frame of the inspector is that of an emitted function, so its places are in the file of that. */
export function debugRows(body: MirInstance["func"]["body"], debug: DebugInfo, moduleKey: string): string {
  // Immutable rows indexed by function-local site. The lexical bitmap
  // and names describe the prefix of the certified Value vector.
  const rows: string[] = [];
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    if (body.op(i) !== OP_DBG_SAFEPOINT) continue;
    const siteId = body.a(i);
    const pos = debug.position(body.siteIn(moduleKey, body.instSites.get(i)));
    const fields = [String(siteId), String(pos.line - 1), String(pos.col - 1), body.debugCaught?.has(siteId) ? "caught" : "open"];
    const slots = body.debugCoroSlots?.get(siteId);
    forBindings(body, siteId, (id, name, operand, guard) => {
      const slot = slots?.[operand];
      const origin = body.debugOrigins!.get(id)!;
      const location = operand < 0 ? "-" : origin.home ? "%" + origin.home.kind :
        slot !== undefined && slot >= 0 ? "@" + slot : "+" + origin.reason;
      fields.push(location + (guard >= 0 ? "?" + guard : "") + ":" + name);
    });
    rows.push(fields.join("\t"));
  }
  return rows.join("\n");
}
