// Pass 1 `m1-lower-hir`: the HIR TreeSeg of one module -> MIR₁ (CFG + Braun SSA with block parameters).
// Nodes and types come from the segment of this module; `new` / `super` ask ProgramView for constructors.
// Expressions and simple statements are here; switch, try / catch / finally and break / continue / return across a finally are in m1-lower-ctl.ts;
// the structural pre-scan (closure parameters, top-level functions, TDZ globals, findEhSharedLocals) is in m1-scan.ts.
// An unsupported node is an ICE with the module and source position (MirIce), never a silent fallback.

import { numericSemantics } from "../../util/numeric-semantics.ts";
import { splitModuleKey, asBindingId, asDefRef, asLocalTypeId, asNodeId, asStrId, makeDefKey, type DefRef, type NodeId } from "../../hir/ids.ts";
import {
  readBinaryLeft, readBinaryOp, readBinaryRight, readCallArgAt, readCallArgCount, readCallRecvMember,
  readCondElse, readCondTest, readCondThen, readConvertExpr, readConvertKind, readElemIndex, readElemObject,
  readElemSetIndex, readElemSetObject, readElemSetValue, readGlobalGetDef, readGlobalSetDef, readGlobalSetValue,
  readHeadSliceAt, readHeadSliceLen, readIfCond, readIfElse, readIfThen, readInstanceofClass, readInstanceofExpr,
  readLetBinding, readLetInit,
  joinF64, readLitNum, readLitBigInt, readLitBool, readLitStr, readLocalGetBinding, readLocalSetBinding, readLocalSetValue, readLogicalOp,
  readLoopBody, readLoopCond, readLoopLabel, readLoopUpdate,
  readPropNameId, readPropObject, readPropSetNameId, readPropSetObject, readPropSetValue, readSliceAt, readSliceLen,
  readUnaryOperand, readUnaryOp,
} from "../../hir/tree/ops.ts";
import {
  BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_DIV, BOP_EQ, BOP_EXP, BOP_GE, BOP_GT, BOP_IN, BOP_INSTANCEOF,
  BOP_LE, BOP_LT, BOP_MOD, BOP_MUL, BOP_NE, BOP_SHL, BOP_SHR, BOP_SUB, BOP_USHR,
  FLAG_CONVERT_ASSERTED, CONV_CHECK, CONV_COERCE, CONV_COERCE_DEFAULT, CONV_WIDEN, FLAG_JOIN_EVAL_PAIR, FLAG_CALL_SPREAD, FLAG_CALL_THIS, FLAG_SUPER_FRESH, FLAG_LOOP_DO_WHILE, FLAG_LOOP_FOR, FLAG_PROP_SET_PRIVATE, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY,
  HK_ARRAY_LIT, HK_AWAIT, HK_BINARY, HK_BLOCK, HK_BLOCK_EXPR, HK_BOX_GET, HK_BOX_NEW, HK_BOX_SET, HK_BREAK, HK_CALL_CLOSURE,
  HK_CALL_DIRECT, HK_CALL_METHOD, HK_CALL_SUPER, HK_CAPTURE_GET, HK_CLOSURE, HK_COND, HK_CONTINUE, HK_CONVERT,
  HK_ELEM, HK_ELEM_SET, HK_EXPR_STMT, HK_GLOBAL_GET, HK_GLOBAL_SET, HK_IF, HK_INSTANCEOF, HK_INTRINSIC, HK_LET, HK_LIT_BIGINT, HK_LIT_BOOL,
  HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF, HK_LOCAL_GET, HK_LOCAL_SET, HK_LOGICAL, HK_LOOP, HK_NEW_DIRECT,
  HK_OBJ_PROP, HK_OBJECT_LIT, HK_PROP, HK_PROP_SET, HK_RETURN, HK_SEQ, HK_STR_JOIN, HK_SUPER_CTOR, HK_SWITCH, HK_THIS,
  HK_THROW, HK_TRY, HK_TUPLE_LIT, HK_UNARY, HK_YIELD, LOP_AND, LOP_NULLISH, LOP_OR, NK_NONE,
  UOP_BIT_NOT, UOP_IS_NULLISH, UOP_NEG, UOP_NOT, UOP_POS, UOP_TYPEOF, UOP_VOID, schemaOf,
  type NodeKind,
} from "../../hir/schema.ts";
import {
  BIND_CONST, BIND_IMPORT, BIND_FLAG_CAPTURED, BIND_FLAG_TDZ, DECL_CTOR, DECL_FLAG_HIDDEN, DECL_FUNC, DECL_GETTER, DECL_GLOBAL, DECL_METHOD, DECL_SETTER, defRefIndex, isLocalDefRef, makeLocalDefRef,
  type ReadableSeg,
  DECL_FIELD,
  DECL_FLAG_ASYNC,
  DECL_FLAG_GENERATOR,
  DECL_FLAG_STATIC,
} from "../../hir/tree/segment.ts";
import { TY_ARRAY, TY_NUMBER, TypeTable, primitiveAdmits } from "../../hir/types/types.ts";
import { ctorOf, nativeCtorEntry, type ClassView, type ProgramView } from "../ir/program-view.ts";
import { FK_CTOR, FK_INIT, FK_METHOD, FK_NORMAL, MirBody, MirModule, type DebugLocation, type DebugScope, type FuncKind, type MirFunc } from "../ir/body.ts";
import { MirBuilder } from "../ir/build.ts";
import { pruneUnreachable } from "../analysis/derived.ts";
import { checkedNarrow } from "../facts/release-facts.ts";
import { MirIce } from "../verification/ice.ts";
import { intrinsicInfo } from "./intrinsics.ts";
import { INTR_REGISTRY_BASE } from "../../fe/shared/registry.ts";
import { arrayLengthLiteral } from "../../fe/assemble/stdlib.ts";
import { IN_ARR_ALLOC, IN_ARR_GET, IN_ARR_LEN, IN_ARR_SET, IN_BIG_ADD, IN_BIG_CMP_NUM, IN_BIG_LIT, IN_BIG_LT, IN_BIG_NEG, IN_BIG_NOT } from "../../hir/intrinsics/registry-defs.ts";
import { lowerBreak, lowerReturn, lowerSwitch, lowerTry, type FinallyCtx, type JumpCtx } from "./m1-lower-ctl.ts";
import { CTOR_RECEIVER, bodyUsesThis, captureSlots, findEhSharedLocals, scanModule, type ModuleScan } from "./m1-scan.ts";
import { CORO_AGEN, awaitValue, lowerAwait, lowerAsyncInit, lowerCoroutine, lowerYield, type CoroCtx } from "./m1-lower-coro.ts";
import {
  REP_I32, REP_U32, REP_REF, BIRTH_REGISTER_ZCT, CALLC_SPREAD, CALLC_THIS, SEND_SPREAD, MTY_BOOLEAN, MTY_NUMBER, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN, MTY_VOID,
  OP_ARR_GET, OP_ARR_SET, OP_ARR_LEN, OP_ARR_NEW, OP_BOOL_NOT, OP_BOX_GET, OP_BOX_NEW, OP_BOX_SET, OP_CALL, OP_CALL_CLOSURE, OP_CLASS_NEW,
  OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_CONST_BOOL, OP_CONST_NULL, OP_CONST_NUM, OP_CONST_STR, OP_CONST_UNDEF,
  OP_CONVERT_CHECK, OP_CONVERT_COERCE, OP_CONVERT_WIDEN, OP_ELEM_GET, OP_ELEM_SET, OP_ENV_GET, OP_ENV_SET, OP_GLOBAL_GET,
  OP_GLOBAL_SET, OP_INSTANCEOF, OP_INSTANCEOF_VALUE, OP_INTRINSIC, OP_LOCAL_GET, OP_LOCAL_SET, OP_NULLISH_TEST, OP_NUM_BINOP, OP_NUM_CMP,
  OP_NUM_UNOP, OP_OBJ_NEW, OP_PROP_GET, OP_PROP_HAS, OP_PROP_SET, OP_SEND, OP_STR_CMP, OP_STR_CONCAT, OP_STR_JOIN,
  OP_DBG_SAFEPOINT, OP_STRICT_EQ, OP_TDZ_CHECK, OP_TRUTHY, OP_TYPEOF, VK_BLOCK_PARAM, VK_INST, VK_PARAM, F_CHECK_AT_USE, F_PRIVATE_NAME, F_TDZ_EARLY, F_TDZ_STATIC, ARR_F64_LITERAL, REP_F64, REP_VALUE, REP_VOID, packWord0,
} from "../ir/ops.ts";
import { enters } from "../ir/enters.ts";
import { CLS_BIGINT, CLS_BOOLEAN, CLS_NUMBER, CLS_STRING, CLS_VOID, arrayElemOf, boxInnerOf, classCtorOf, classOf, classDefOf, funcSigOf, funcThisTypeOf, isArrayLike, repOfType, admitsNullish, claimsTuplesOf, guardsTuple } from "../ir/type-class.ts";

/** Declaration path of the module initializer (`<module_init>`, DefKey = `<module key>#<init>`). */
export const INIT_DECL_PATH = "<init>";

const NUM_BINOPS: readonly number[] = [
  BOP_ADD, BOP_SUB, BOP_MUL, BOP_DIV, BOP_MOD, BOP_EXP, BOP_BIT_OR, BOP_BIT_XOR, BOP_BIT_AND, BOP_SHL, BOP_SHR, BOP_USHR,
];
const CMP_OPS: readonly number[] = [BOP_LT, BOP_LE, BOP_GT, BOP_GE];
/** bigint binary operators -> registry primitives (order of BIG_BINARY_PRIMS in registry-defs.ts: add sub mul div rem pow and or xor shl sar). */
const BIG_BINOPS: readonly number[] = [BOP_ADD, BOP_SUB, BOP_MUL, BOP_DIV, BOP_MOD, BOP_EXP, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_SHL, BOP_SHR];
/** Turns `a op x` into `x op' a`. */
/** Same order as CMP_OPS: `CMP_SWAPPED[i]` is `CMP_OPS[i]` with its operands swapped. */
const CMP_SWAPPED: readonly number[] = [BOP_GT, BOP_GE, BOP_LT, BOP_LE];

/** Lowering state of one function. m1-lower-ctl.ts reads and writes these fields directly (two files of one pass). */
export class FuncLowerer {
  readonly seg: ReadableSeg;
  readonly types: TypeTable;
  readonly mod: MirModule;
  readonly scan: ModuleScan;
  readonly body = new MirBody();
  readonly b: MirBuilder;
  readonly kind: FuncKind;
  readonly birth: number;
  readonly jumps: JumpCtx[] = [];
  readonly finallies: FinallyCtx[] = [];
  /** The current handler block (new blocks are attached to it; -1 = not inside a try). */
  curUnwind = -1;
  catchDepth = 0;
  /** Inside an HK_BLOCK_EXPR: its statements are the front end's setup for one source expression, whose statement
   * already has its safepoint. Another one at the same source position would stop a line breakpoint twice. */
  private exprSetupDepth = 0;
  /** Only readLocal contributes flow checks. Explicit HK_CONVERT guards never enter this list. */
  readonly ehSlots = new Map<number, { slot: number; writeType: number | undefined; flowChecks: number[] }>();
  readonly localSlots: number[] = [];
  retType = MTY_VOID;
  private readonly declared = new Set<number>();
  self = -1;
  /** Type of the self parameter: the class of a method or constructor, T for `function (this: T)`. */
  selfType = 0;
  env = -1;
  /** Lowering state of a coroutine step function (m1-lower-coro.ts); undefined for plain functions. */
  coro: CoroCtx | undefined;
  /** Deferred receiver checks for HK_ELEM/HK_ELEM_SET whose receiver was an unsealed loop phi (resolved after flattenAliases). */
  private readonly deferredElemChecks: { readonly inst: number; readonly objTy: number }[] = [];

  private readonly view: ProgramView;
  private captures: Map<number, number> | undefined;
  private scope: DebugScope | undefined;

  constructor(view: ProgramView, seg: ReadableSeg, types: TypeTable, mod: MirModule, scan: ModuleScan, kind: FuncKind) {
    this.view = view;
    if (view.debugInfo && !view.inspect) {
      this.body.debugSSA = new Map();
      this.body.debugOrigins = new Map();
    }
    if (view.inspect) {
      this.scope = { parent: undefined, bindings: new Set() };
      this.body.debugCaught = new Set();
      this.body.debugScopes = new Map();
      this.body.debugLocations = new Map();
      const pkg = splitModuleKey(seg.moduleKey).pkg;
      if (pkg !== "std" && pkg !== "lith") this.body.debugOrigins = new Map();
    }
    this.seg = seg;
    this.types = types;
    this.mod = mod;
    this.scan = scan;
    this.kind = kind;
    this.birth = BIRTH_REGISTER_ZCT;
    this.b = new MirBuilder(this.body, MTY_UNDEFINED);
  }

  ice(n: NodeId, what: string): MirIce {
    return new MirIce(this.seg.moduleKey, n === 0 ? -1 : this.seg.posOf(n), what);
  }

  lower(defIdx: number, declIdx: number, hasSelf: boolean, retType: number, bodyNode: NodeId, roots?: Int32Array): MirFunc {
    this.retType = retType;
    this.b.newEntryBlock();
    const rootList: NodeId[] = roots !== undefined ? [...roots].map((r) => asNodeId(r)) : [bodyNode];
    const init = declIdx >= 0 ? this.seg.getDecl(declIdx).parameterInit : asNodeId(0);
    if (init !== 0) rootList.unshift(init);
    this.allocEhSlots(rootList);
    const params = this.makeParams(declIdx, hasSelf, true);
    for (const r of rootList) this.stmt(r);
    if (!this.b.isDead) {
      if (this.kind === FK_CTOR) this.b.ret(this.ctorReceiver());
      else if (this.isVoidReturn()) this.b.ret(-1);
      else this.b.ret(this.b.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
    }
    pruneUnreachable(this.body);
    this.finalizeReads();
    const declType = declIdx >= 0 ? this.seg.getDecl(declIdx).typeId as number : 0;
    return { defIdx, kind: this.kind, params, hasSelf, env: this.env, localSlots: this.localSlots, declType, retType, body: this.body };
  }

  /** Backedges can add writes after a read. Settle provisional narrowings before coroutine splitting
   * or any consumer can use a check as evidence. A mixed slot has no common positive type id. */
  finalizeReads(): void {
    const body = this.body;
    for (const eh of this.ehSlots.values()) {
      for (const v of eh.flowChecks) {
        if (body.valueType(v) !== eh.writeType) continue;
        const i = body.valueDef(v);
        if (body.instBlock(i) < 0) continue;
        body.makeAlias(v, body.a(i));
        body.removeInst(i);
      }
    }
    body.flattenAliases();
    this.finalizeElemChecks();
  }

  /**
   * After all loop blocks are sealed and trivial phis flattened, check any HK_ELEM/HK_ELEM_SET whose receiver
   * was an unsealed block param that resolved to a wider type (e.g. `string[] | undefined` from Record indexing).
   */
  finalizeElemChecks(): void {
    const body = this.body;
    for (const { inst, objTy } of this.deferredElemChecks) {
      const b = body.instBlock(inst);
      if (b < 0) continue;
      const obj = body.resolve(body.a(inst));
      const valTy = body.valueType(obj);
      const needCheck = (isArrayLike(this.types, objTy) && !isArrayLike(this.types, valTy))
        || (body.op(inst) === OP_ELEM_GET && classOf(this.types, objTy) === CLS_STRING && classOf(this.types, valTy) !== CLS_STRING);
      if (!needCheck) continue;
      body.setA(inst, enters(this.types, body, objTy, obj, (op, type, v) => {
        const checked = body.newValue(VK_INST, type, -1);
        body.insertInstBefore(b, inst, packWord0(op), checked, v, type, body.instSites.get(inst));
        return checked;
      }));
    }
  }

  /** Locals chosen by findEhSharedLocals go to local slots instead. */
  allocEhSlots(roots: readonly NodeId[]): void {
    if (this.scope && this.body.debugOrigins) {
      this.captures = captureSlots(this.seg, roots, this.view.langItem("tdzGet"), (bind, name) => {
        this.body.debugOrigins!.set(bind, { name, site: -1, reason: "box" });
      });
      for (const bind of this.captures.keys()) this.initialized(bind);
    }
    for (const [bind, type] of findEhSharedLocals(this.seg, roots, this.kind === FK_CTOR ? this.retType : undefined)) {
      this.ehSlots.set(bind, { slot: this.allocSlot(type), writeType: undefined, flowChecks: [] });
    }
  }

  /** The declared parameters: binding (0 = none) and type, by position. */
  makeParamTypes(declIdx: number): { readonly bind: number; readonly type: number }[] {
    if (declIdx < 0) return [];
    const sig = funcSigOf(this.types, this.seg.getDecl(declIdx).typeId as number);
    return (this.scan.params.get(declIdx) ?? []).map((id, k) => ({
      bind: id,
      type: id !== 0 ? this.seg.getBind(asBindingId(id)).typeId as number : (sig?.params[k]?.type ?? MTY_UNKNOWN),
    }));
  }

  /**
   * Parameters of the direct entry (VK_PARAM; self comes first if there is one). `bind`: write each value into its parameter binding,
   * for a plain function body or for parameter initialization at a coroutine call.
   */
  makeParams(declIdx: number, hasSelf: boolean, bind: boolean): number[] {
    const params: number[] = [];
    if (hasSelf) {
      this.self = this.body.newValue(VK_PARAM, this.selfType, 0);
      params.push(this.self);
      if (this.kind === FK_CTOR) {
        this.b.declareVar(CTOR_RECEIVER, this.retType);
        this.setCtorReceiver(this.self);
      }
    }
    for (const { bind: id, type } of this.makeParamTypes(declIdx)) {
      const v = this.body.newValue(VK_PARAM, type, params.length);
      params.push(v);
      if (bind && id !== 0) {
        this.writeLocal(id, v);
        this.initialized(id);
      }
    }
    return params;
  }

  private setCtorReceiver(value: number): void {
    const eh = this.ehSlots.get(CTOR_RECEIVER);
    if (eh) this.emit(OP_LOCAL_SET, 0, eh.slot, value);
    else this.b.writeVar(CTOR_RECEIVER, this.b.cur, value);
  }

  private ctorReceiver(): number {
    const eh = this.ehSlots.get(CTOR_RECEIVER);
    return eh ? this.emit(OP_LOCAL_GET, this.retType, eh.slot, 0) : this.b.readVar(CTOR_RECEIVER);
  }

  /**
   * What `return e` of a constructor makes the result of `new`: an object replaces the receiver, and a base class takes no notice of any
   * other value. In a derived class such a value is a TypeError, which the conversion to the class gives.
   */
  private ctorResult(e: NodeId): number {
    if (e === 0) return this.ctorReceiver();
    const v = this.exprAs(e, this.retType);
    const type = this.body.valueType(v);
    if (repOfType(this.types, type) === REP_REF && classOf(this.types, type) !== CLS_STRING) return v;
    const own = classDefOf(this.types, this.retType);
    if (own !== undefined && this.view.classInfo(own)?.superDef !== undefined) return this.check(v, this.retType, false);
    const done = this.newBlock(), object = this.newBlock(), ignored = this.newBlock();
    const result = this.b.addExplicitParam(done, this.retType);
    const next = (test: number, yes: number): void => {
      const no = this.newBlock();
      this.b.br(test, yes, no);
      this.b.sealBlock(no);
      this.b.cur = no;
    };
    next(this.emit(OP_NULLISH_TEST, MTY_BOOLEAN, v, 0), ignored);
    const kind = this.emit(OP_TYPEOF, MTY_STRING, v, 0);
    const is = (name: string): number =>
      this.emit(OP_STRICT_EQ, MTY_BOOLEAN, kind, this.emit(OP_CONST_STR, MTY_STRING, this.mod.internString(name), 0), BOP_EQ);
    next(is("function"), object);
    this.b.br(is("object"), object, ignored);
    this.b.sealBlock(ignored);
    this.b.cur = ignored;
    this.b.jump(done, [this.ctorReceiver()]);
    this.b.sealBlock(object);
    this.b.cur = object;
    this.b.jump(done, [this.check(v, this.retType, false)]);
    this.b.sealBlock(done);
    this.b.cur = done;
    return result;
  }

  isVoidReturn(): boolean {
    return this.retType === MTY_VOID || this.kind === FK_INIT || classOf(this.types, this.retType) === CLS_VOID;
  }

  allocSlot(type: number): number {
    this.localSlots.push(type);
    return this.localSlots.length - 1;
  }

  /** A new block is attached to the current handler block. */
  newBlock(): number {
    return this.b.newBlock(this.curUnwind);
  }

  declare(bind: number): void {
    if (this.declared.has(bind)) return;
    this.declared.add(bind);
    this.b.declareVar(bind, this.seg.getBind(asBindingId(bind)).typeId);
  }

  /**
   * `v` as a value of type `ty`, checked. `void` drops the value and asks nothing of it (R1): what a `void` call returned stays.
   * `asserted`: the source claims the type here. Otherwise a tuple is only unboxed (guardsTuple).
   */
  check(v: number, ty: number, asserted: boolean): number {
    if (!asserted && classOf(this.types, ty) !== CLS_VOID) return enters(this.types, this.body, ty, v, (op, type, x) => this.emit(op, type, x, type));
    return this.emit(classOf(this.types, ty) === CLS_VOID ? OP_CONVERT_WIDEN : OP_CONVERT_CHECK, ty, v, ty);
  }

  /** `v!` where the type still has other members beside a tuple: such a value stays boxed, so null and undefined are tested here. */
  private nonNull(v: number, ty: number): number {
    if (repOfType(this.types, ty) === REP_REF || admitsNullish(this.types, ty) || !admitsNullish(this.types, this.body.valueType(v))) return this.check(v, ty, false);
    const missing = this.newBlock(), present = this.newBlock(), join = this.newBlock();
    const result = this.b.addExplicitParam(join, ty);
    this.b.br(this.emit(OP_NULLISH_TEST, MTY_BOOLEAN, v, 0), missing, present);
    this.b.sealBlock(missing);
    this.b.sealBlock(present);
    this.b.cur = missing;
    this.b.jump(join, [this.check(v, ty, true)]); // throws
    this.b.cur = present;
    this.b.jump(join, [this.check(v, ty, false)]);
    this.b.sealBlock(join);
    this.b.cur = join;
    return result;
  }

  /**
   * Reads a local (HK_LOCAL_GET). `type` is the type the checker narrowed to at this read (after `instanceof`, a null check, a discriminant or a
   * type predicate). If it differs from what MIR knows about the value, a convert.check to the narrowed type is added: narrowing comes from
   * control flow and is not trusted here (like a user type predicate); release removes the check under a dominating condition in M3. The
   * front end decides which narrowings are nominal facts: where a structural collapse happens at a join (`A | B | Shape` reduced to `A`),
   * bindingTypeAt of the checker has already written back the declared type. A local shared with a handler block (ehSlots) is always read with
   * local.get at the declared type of the slot, then narrowed by the same rule.
   */
  readLocal(bind: number, type: number): number {
    const declTy = this.seg.getBind(asBindingId(bind)).typeId as number;
    const eh = this.ehSlots.get(bind);
    let v: number;
    if (eh !== undefined) {
      const slot = eh.slot;
      const stored = this.localSlots[slot]!;
      v = this.emit(OP_LOCAL_GET, stored, slot, 0);
      if (stored !== declTy && type > 0) return this.check(v, type, !claimsTuplesOf(this.types, declTy, type));
    }
    else {
      this.declare(bind);
      v = this.b.readVar(bind);
    }
    if (type > 0 && type !== declTy && type !== this.body.valueType(v)) {
      const checked = this.check(v, type, !claimsTuplesOf(this.types, declTy, type));
      if (eh !== undefined) eh.flowChecks.push(checked);
      return checked;
    }
    return v;
  }

  /**
   * The value is a class instance but the local is declared with another type (structural type, interface, base class): member access
   * through the local must follow the declared type (m4-lower-open-poly picks field / accessor / ext table by static type). Nothing else
   * is widened: a temporary binding of the front end may be declared narrower than its initial value (callee of an optional chain), and
   * the value may be an unchecked read (Value representation), which unboxing at the write would throw on too early. A primitive seen
   * through an object type that accepts primitives (`const r: { concat(s: string): string } = "a"`) is the same case: otherwise a member
   * read on the object branch is treated as reading the string's own member.
   */
  private viewsInstanceAs(v: number, declTy: number): boolean {
    const have = this.body.valueType(v);
    if (declTy <= 0 || have === declTy) return false;
    const cls = classDefOf(this.types, have);
    if (cls !== undefined) return classDefOf(this.types, declTy) !== cls;
    const c = classOf(this.types, have);
    if (c !== CLS_STRING && c !== CLS_NUMBER && c !== CLS_BOOLEAN && c !== CLS_BIGINT) return false;
    const decl = this.types.getType(asLocalTypeId(declTy));
    return decl !== undefined && primitiveAdmits(decl) !== 0;
  }

  /** A representation widening does not check the value. Only a Value slot and void can take a bare undefined. */
  private checkInitialValue(value: number, type: number, target: string): void {
    let v = this.body.resolve(value);
    while (this.body.valueKind(v) === VK_INST) {
      const i = this.body.valueDef(v);
      const op = this.body.op(i);
      if (op === OP_CONST_UNDEF) {
        const rep = repOfType(this.types, type);
        if (rep !== REP_VALUE && rep !== REP_VOID)
          throw new MirIce(this.seg.moduleKey, this.b.site, `undefined in narrow ${target}`);
      }
      if (op !== OP_CONVERT_WIDEN) break;
      v = this.body.resolve(this.body.a(i));
    }
  }

  /**
   * Writes a local: the value in the SSA variable has the declared type of the binding (in `const o: { on: boolean | number } = f`, o has
   * that structural type, not the class of f). A class instance of another type (viewsInstanceAs) gets a convert.widen at the write: later
   * writes through o follow the members of the declared type (not the fields of F), and narrowing reads by node type add their own
   * convert.check (readLocal). Frame slots (local.set) already store the representation of the declared type. `widen = false`: the
   * undefined written by a declaration without initializer.
   */
  writeLocal(bind: number, v0: number, widen = true): void {
    const eh = this.ehSlots.get(bind);
    const declTy = this.seg.getBind(asBindingId(bind)).typeId as number;
    if (eh !== undefined) {
      const slot = eh.slot;
      // findEhSharedLocals gives an uninitialized declaration an unknown slot. Write the placeholder explicitly, so the frame's initial zero is never read.
      this.checkInitialValue(v0, this.localSlots[slot]!, "frame");
      // Only checked or naturally narrow definitions are trusted. An index read and the like may carry undefined even when marked number.
      const v = this.body.resolve(v0);
      const type = this.body.valueType(v);
      const proven = type > 0 && checkedNarrow(this.types, this.body, v) && !this.viewsInstanceAs(v, declTy);
      eh.writeType = proven && (eh.writeType === undefined || eh.writeType === type) ? type : -1;
      this.emit(OP_LOCAL_SET, 0, slot, v0);
      return;
    }
    if (widen) this.checkInitialValue(v0, declTy, "local");
    const v = widen && this.viewsInstanceAs(v0, declTy) ? this.emit(OP_CONVERT_WIDEN, declTy, v0, declTy) : v0;
    this.declare(bind);
    this.b.writeVar(bind, this.b.cur, v);
    if (this.body.debugSSA) this.body.bindDebug(v, bind);
    if (this.switchBindings?.has(bind)) this.b.writeVar(-2 * bind, this.b.cur, v);
  }

  defIdxOf(ref: number): number {
    return this.mod.internDef(this.seg.resolveDefKey(asDefRef(ref)));
  }

  emit(code: number, type: number, a: number, b: number, subop = 0, flags = 0): number {
    return this.b.emit(code, type, a, b, subop, flags);
  }

  private privateName(n: NodeId): number {
    return (this.seg.flagsOf(n) & FLAG_PROP_SET_PRIVATE) !== 0 ? F_PRIVATE_NAME : 0;
  }

  /** Evaluate all arguments before allocation. A native factory owns allocation
   * and has no receiver. Managed constructors initialize an existing object. */
  private construct(n: NodeId, cls: number, args: number[], ty: number, self?: number): number {
    const key = this.mod.def(cls);
    const info = this.view.classInfo(key);
    if (info === undefined) throw this.ice(n, `unknown class ${key}`);
    const factory = nativeCtorEntry(this.view, key);
    if (factory !== undefined) {
      if (self !== undefined) throw this.ice(n, `native class ${key} cannot initialize super`);
      return this.emit(OP_CALL, ty, this.mod.internDef(factory), this.list(args));
    }
    const ctor = ctorOf(this.view, info);
    const obj = self ?? this.emit(OP_CLASS_NEW, ty, cls, this.birth);
    if (ctor !== undefined) {
      const def = this.mod.internDef(ctor);
      const operands = this.list([obj, ...args]);
      // Even a derived constructor with no explicit return can forward a
      // replacement from super(). Unknown bodies conservatively use the result.
      for (let c: ClassView | undefined = info; c; c = c.superDef ? this.view.classInfo(c.superDef) : undefined) {
        if (c.ctorDefKey !== undefined && !this.scan.noValueReturn.has(c.ctorDefKey))
          return this.emit(OP_CALL, ty, def, operands);
      }
      this.body.appendInst(this.b.cur, packWord0(OP_CALL), -1, def, operands, this.b.site);
    } else if (args.length !== 0) throw this.ice(n, `class ${key} has no constructor but new passes ${args.length} args`);
    return obj;
  }

  list(items: readonly number[], prefix: readonly number[] = []): number {
    return this.body.allocExtra([...prefix, items.length, ...items]);
  }

  /** A boolean condition: a non-boolean value goes through truthy first. */
  cond(n: NodeId): number {
    return this.truthy(this.expr(n));
  }

  private truthy(v: number): number {
    // MIR comparisons already produce a boolean. A source-typed field may still be boxed.
    return this.body.valueType(v) === MTY_BOOLEAN ? v : this.emit(OP_TRUTHY, MTY_BOOLEAN, v, 0);
  }

  private toStr(v: number, hint: number): number {
    if (classOf(this.types, this.body.valueType(v)) === CLS_STRING) return v;
    return this.emit(OP_CONVERT_COERCE, MTY_STRING, v, MTY_STRING, hint);
  }

  private exprs(n: NodeId, count: (n: NodeId) => number, at: (n: NodeId, i: number) => NodeId): number[] {
    const out: number[] = [];
    const len = count(n);
    for (let i = 0; i < len; i++) out.push(this.expr(at(n, i)));
    return out;
  }

  private callArgs(n: NodeId): number[] {
    const out = this.exprs(n, (x) => readCallArgCount(this.seg, x), (x, i) => readCallArgAt(this.seg, x, i));
    this.b.site = this.seg.posOf(n);
    return out;
  }

  /** The name of an imported variable in this module (ReferenceError reports it, not the declared name in the other module). */
  private importedName(ref: DefRef): string {
    for (let i = 1; i <= this.seg.bindCount; i++) {
      const bind = this.seg.getBind(asBindingId(i));
      if ((bind.kindAndFlags & 0xff) === BIND_IMPORT && bind.ownerOrDef === ref) return bind.name;
    }
    return this.seg.getImport(defRefIndex(ref)).declPath;
  }

  private tdzCheck(n: NodeId, ref: number): number {
    if ((this.seg.flagsOf(n) & FLAG_TDZ_CHECK) === 0) return F_TDZ_STATIC;
    const dref = asDefRef(ref);
    const key = this.seg.resolveDefKey(dref);
    const name = isLocalDefRef(dref) ? this.seg.getDecl(defRefIndex(dref)).name : this.importedName(dref);
    // Checked only because this module may be entered early (FLAG_TDZ_EARLY): release drops it if the module is in no import cycle (release-pipeline.ts)
    const early = (this.seg.flagsOf(n) & FLAG_TDZ_EARLY) !== 0 ? F_TDZ_EARLY : 0;
    this.emit(OP_TDZ_CHECK, 0, this.mod.internDef(key), this.mod.internString(name), 0, early);
    return early;
  }

  // ---- Expressions ----

  /**
   * An expression that lands in a position of declared type `expect`. A new array literal takes its storage kind from the target array
   * type: the checker types the literal in `const a: unknown[] = [1, 2]` as `number[]` and inserts no widening at the assignment, so by the
   * literal's type a Float64 store would be built and a later `a.push("x")` rejected by the runtime for the kind. A literal has no other
   * alias, so building it with the target type matches JS.
   */
  exprAs(n: NodeId, expect: number): number {
    const k = this.seg.kindOf(n);
    if (expect > 0 && k === HK_ARRAY_LIT && expect !== (this.seg.typeOf(n) as number)) {
      const e = this.types.getType(asLocalTypeId(expect));
      if (e !== undefined && e.tag === TY_ARRAY) return this.arrayLit(n, expect);
    }
    return this.expr(n);
  }

  private intrinsic(n: NodeId, ty: number): number {
    const id = this.seg.slotA(n);
    const info = intrinsicInfo(id);
    if (info === undefined) throw this.ice(n, `unsupported in dev: intrinsic ${id} (not in mir/lowering/intrinsics.ts)`);
    const args = this.callArgs(n);
    switch (id - INTR_REGISTRY_BASE) {
      case IN_ARR_GET: return this.emit(OP_ARR_GET, ty, args[0]!, args[1]!);
      case IN_ARR_SET: return this.emit(OP_ARR_SET, ty, args[0]!, this.body.allocExtra(args.slice(1)));
      case IN_ARR_LEN: return this.emit(OP_ARR_LEN, ty, args[0]!, 0);
    }
    return this.emit(OP_INTRINSIC, ty, id, this.list(args));
  }

  private callDirect(n: NodeId, ty: number): number {
    const seg = this.seg;
    const key = this.scan.calls?.get(n);
    const target = key ?? seg.resolveDefKey(asDefRef(seg.slotA(n)));
    if (target === this.scan.arrayCtor) {
      const length = arrayLengthLiteral(seg, n);
      if (length !== undefined) return this.emit(OP_INTRINSIC, ty, INTR_REGISTRY_BASE + IN_ARR_ALLOC, this.list([this.expr(length)]));
    }
    const def = this.mod.internDef(target);
    const args = this.callArgs(n);
    // FLAG_CALL_THIS: the first argument is this (a static member that uses this, called through the class; the front end passes the class
    // value). Without it, a bare call of a `this: T` function (T accepts undefined, e.g. `this: unknown`): this is undefined
    if ((seg.flagsOf(n) & FLAG_CALL_THIS) === 0 && funcThisTypeOf(this.types, this.calleeTypeOf(seg.slotA(n))) !== 0) {
      args.unshift(this.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
    }
    return this.emit(OP_CALL, ty, def, this.list(args));
  }

  private numericLiteral(n: NodeId, length: number): number | undefined {
    const seg = this.seg;
    const words = [this.birth, 0, length];
    for (let k = 0; k < length; k++) {
      let item = readSliceAt(seg, n, k);
      let sign = 0;
      if (seg.kindOf(item) === HK_UNARY) {
        const unary = seg.at(item, HK_UNARY);
        if (readUnaryOp(seg, unary) !== UOP_NEG) return undefined;
        sign = 0x80000000;
        item = readUnaryOperand(seg, unary);
      }
      // Never evaluate names, conversions, spreads or effects during this probe.
      if (seg.kindOf(item) !== HK_LIT_NUM) return undefined;
      words.push(seg.slotA(item), seg.slotB(item) ^ sign);
    }
    return this.body.allocExtra(words);
  }

  private arrayLit(n: NodeId, ty: number): number {
    const seg = this.seg;
    const length = readSliceLen(seg, n);
    // Two cache lines of doubles amortize a bulk operation and its template.
    if (length >= 16) {
      const elem = arrayElemOf(this.types, ty);
      if (elem !== undefined && repOfType(this.types, elem) === REP_F64) {
        const data = this.numericLiteral(n, length);
        if (data !== undefined) return this.emit(OP_ARR_NEW, ty, ty, data, ARR_F64_LITERAL);
      }
    }
    const elems = this.exprs(n, (x) => readSliceLen(seg, x), (x, i) => readSliceAt(seg, x, i));
    return this.emit(OP_ARR_NEW, ty, ty, this.list(elems, [this.birth]));
  }

  /** A number / string / boolean literal node `n` with result type `ty` (reads of constant globals also come here, SEC_DECLS.literalInit). */
  private literal(n: NodeId, ty: number): number {
    const seg = this.seg;
    switch (seg.kindOf(n)) {
      case HK_LIT_NUM: return this.emit(OP_CONST_NUM, ty, seg.slotA(n), seg.slotB(n));
      case HK_LIT_STR: return this.emit(OP_CONST_STR, ty, this.mod.internString(readLitStr(seg, seg.at(n, HK_LIT_STR))), 0);
      case HK_LIT_BOOL: return this.emit(OP_CONST_BOOL, ty, readLitBool(seg, seg.at(n, HK_LIT_BOOL)) ? 1 : 0, 0);
      default: throw this.ice(n, "not a number, string or boolean literal");
    }
  }

  private knownLiteral(n: NodeId): NodeId | undefined {
    const seg = this.seg;
    if (seg.kindOf(n) !== HK_GLOBAL_GET) return LIT_CLASS.has(seg.kindOf(n)) ? n : undefined;
    const ref = readGlobalGetDef(seg, seg.at(n, HK_GLOBAL_GET));
    const lit = isLocalDefRef(ref) ? seg.getDecl(defRefIndex(ref)).literalInit : undefined;
    return lit !== undefined && lit !== 0 && classOf(this.types, seg.typeOf(n)) === LIT_CLASS.get(seg.kindOf(lit)) ? lit : undefined;
  }

  /** A case label the compiler knows, as the target holds it: a 32-bit target rounds the discriminant too. */
  caseKey(n: NodeId): number | string | undefined {
    const seg = this.seg;
    // A fractional label can round to an integer on Val32, then lose another bit when boxed for ===.
    // Leave it to strict comparisons until dispatchInitializedCases knows the operand representations.
    const numericKey = (value: number) => Number.isInteger(value) ? numericSemantics(this.view.target).caseKey(value) : undefined;
    if (seg.kindOf(n) === HK_LOCAL_GET) {
      const id = readLocalGetBinding(seg, seg.at(n, HK_LOCAL_GET));
      const bind = seg.getBind(id);
      if ((bind.kindAndFlags & 0xff) !== BIND_CONST || !this.declared.has(id) || this.ehSlots.has(id)) return undefined;
      const v = this.b.readVar(id);
      if (this.body.valueKind(v) !== VK_INST || classOf(this.types, this.body.valueType(v)) !== classOf(this.types, seg.typeOf(n))) return undefined;
      const i = this.body.valueDef(v);
      if (this.body.op(i) === OP_CONST_NUM) return numericKey(joinF64(this.body.a(i), this.body.b(i)));
      if (this.body.op(i) === OP_CONST_STR) return this.mod.string(this.body.a(i));
      return undefined;
    }
    if (seg.kindOf(n) === HK_GLOBAL_GET && (seg.flagsOf(n) & FLAG_TDZ_CHECK) !== 0) return undefined;
    const lit = this.knownLiteral(n);
    if (lit === undefined) return undefined;
    if (seg.kindOf(lit) === HK_LIT_NUM) return numericKey(readLitNum(seg, seg.at(lit, HK_LIT_NUM)));
    if (seg.kindOf(lit) === HK_LIT_STR) return readLitStr(seg, seg.at(lit, HK_LIT_STR));
    return undefined;
  }

  /** `read` "raw": the consumer asks the value for no type, so a direct read of a local is not checked against the type narrowed there. */
  expr(n: NodeId, read: "flow" | "raw" = "flow"): number {
    const seg = this.seg;
    const k = seg.kindOf(n);
    if (k === NK_NONE) throw this.ice(n, "missing expression node");
    const ty = seg.typeOf(n) as number;
    this.b.site = seg.posOf(n);
    switch (k) {
      case HK_LIT_NUM: case HK_LIT_STR: case HK_LIT_BOOL: return this.literal(n, ty);
      case HK_LIT_BIGINT: {
        // The decimal digit string goes to big.lit; in HIR a literal within i64 is two 32-bit halves, any other is a string
        const digits = readLitBigInt(seg, seg.at(n, HK_LIT_BIGINT)).toString(10);
        return this.bigPrim(IN_BIG_LIT, ty, [this.emit(OP_CONST_STR, MTY_STRING, this.mod.internString(digits), 0)]);
      }
      case HK_LIT_NULL: return this.emit(OP_CONST_NULL, ty, 0, 0);
      case HK_LIT_UNDEF: return this.emit(OP_CONST_UNDEF, ty, 0, 0);
      case HK_THIS: {
        if (this.self < 0) {
          throw this.ice(n, "HK_THIS outside a class method or constructor: an object-literal method that uses `this` needs the front end's receiver marker");
        }
        return this.kind === FK_CTOR ? this.ctorReceiver() : this.self;
      }
      case HK_LOCAL_GET: {
        const bind = readLocalGetBinding(seg, seg.at(n, HK_LOCAL_GET)) as number;
        return this.readLocal(bind, read === "raw" ? 0 : ty);
      }
      case HK_LOCAL_SET: {
        const node = seg.at(n, HK_LOCAL_SET);
        const bind = readLocalSetBinding(seg, node) as number;
        const v = this.exprAs(readLocalSetValue(seg, node), this.seg.getBind(asBindingId(bind)).typeId as number);
        this.writeLocal(bind, v);
        return v;
      }
      case HK_GLOBAL_GET: {
        const ref = readGlobalGetDef(seg, seg.at(n, HK_GLOBAL_GET)) as number;
        const tdz = this.tdzCheck(n, ref);
        // A read typed as the literal's own class (number / string / boolean) is the literal. Any other read type (a lying
        // type guard narrowing the const's `unknown` to number, h11) keeps the slot read and M4's checked unbox.
        const lit = this.knownLiteral(n);
        if (lit !== undefined) return this.literal(lit, ty);
        return this.emit(OP_GLOBAL_GET, ty, this.defIdxOf(ref), 0, 0, tdz);
      }
      case HK_GLOBAL_SET: {
        const node = seg.at(n, HK_GLOBAL_SET);
        const ref = readGlobalSetDef(seg, node) as number;
        const gref = asDefRef(ref);
        const v = this.exprAs(readGlobalSetValue(seg, node), isLocalDefRef(gref) ? seg.getDecl(defRefIndex(gref)).typeId as number : 0);
        this.tdzCheck(n, ref);
        this.emit(OP_GLOBAL_SET, 0, this.defIdxOf(ref), v);
        return v;
      }
      case HK_CAPTURE_GET: {
        if (this.env < 0) this.env = this.body.newValue(VK_PARAM, MTY_UNKNOWN, -1);
        return this.emit(OP_ENV_GET, ty, this.env, seg.slotA(n));
      }
      case HK_CLOSURE: return this.closure(n, ty);
      // The TDZ of a captured box is expressed by t6 calling std @lang tdzHole / tdzGet directly; there is no flag here
      case HK_BOX_NEW: return this.emit(OP_BOX_NEW, ty, this.expr(asNodeId(seg.slotA(n))), this.birth);
      // The read type is the content type of the box (declared type of the binding; unknown for a Value box, which t6 narrows with its own
      // check), not the checker narrowed type of the node: a closure may rewrite the binding in the box, and the checker narrowing does not see
      // assignments inside closures (`if (o instanceof A) { write(); o.w }`), so unboxing at the narrowed type would turn a valid program
      // into a TypeError
      case HK_BOX_GET: {
        const box = this.expr(asNodeId(seg.slotA(n)));
        return this.emit(OP_BOX_GET, boxInnerOf(this.types, this.body.valueType(box)) ?? ty, box, 0);
      }
      case HK_BOX_SET: {
        const box = this.expr(asNodeId(seg.slotA(n)));
        const v = this.expr(asNodeId(seg.slotB(n)));
        this.emit(OP_BOX_SET, 0, box, v);
        return v;
      }
      case HK_UNARY: return this.unary(n, ty);
      case HK_BINARY: return this.binary(n, ty);
      case HK_INSTANCEOF: {
        // `x instanceof C` with a statically named class C (the front end passes the class DefRef)
        const node = seg.at(n, HK_INSTANCEOF);
        return this.emit(OP_INSTANCEOF, MTY_BOOLEAN, this.expr(readInstanceofExpr(seg, node)), this.defIdxOf(readInstanceofClass(seg, node)));
      }
      case HK_LOGICAL: return this.logical(n, ty);
      case HK_COND: return this.condExpr(n, ty);
      case HK_SEQ: {
        const node = seg.at(n, HK_SEQ);
        this.expr(readBinaryLeft(seg, node));
        return this.expr(readBinaryRight(seg, node));
      }
      case HK_PROP: {
        const node = seg.at(n, HK_PROP);
        const obj = this.expr(readPropObject(seg, node));
        return this.emit(OP_PROP_GET, ty, obj, this.mod.internString(seg.strings.get(readPropNameId(seg, node))), 0, this.privateName(n));
      }
      case HK_PROP_SET: {
        const node = seg.at(n, HK_PROP_SET);
        const obj = this.expr(readPropSetObject(seg, node));
        const v = this.expr(readPropSetValue(seg, node));
        this.emit(OP_PROP_SET, 0, obj, this.body.allocExtra([this.mod.internString(seg.strings.get(readPropSetNameId(seg, node))), v]), 0, this.privateName(n));
        return v;
      }
      case HK_ELEM: {
        const node = seg.at(n, HK_ELEM);
        const objNode = readElemObject(seg, node);
        let obj = this.expr(objNode);
        const objTy = seg.typeOf(objNode) as number;
        const valTy = this.body.valueType(obj);
        const expectsElemRecv = objTy > 0 && (isArrayLike(this.types, objTy) || classOf(this.types, objTy) === CLS_STRING);
        const idx = this.expr(readElemIndex(seg, node));
        if (
          objTy > 0
          && (
            (isArrayLike(this.types, objTy) && !isArrayLike(this.types, valTy))
            || (classOf(this.types, objTy) === CLS_STRING && classOf(this.types, valTy) !== CLS_STRING)
          )
        ) {
          obj = this.check(obj, objTy, false);
        }
        const res = this.emit(OP_ELEM_GET, ty, obj, idx);
        if (expectsElemRecv && this.body.valueKind(obj) === VK_BLOCK_PARAM) {
          const inst = this.body.valueDef(res);
          if (inst >= 0) this.deferredElemChecks.push({ inst, objTy });
        }
        return res;
      }
      case HK_ELEM_SET: {
        const node = seg.at(n, HK_ELEM_SET);
        const objNode = readElemSetObject(seg, node);
        let obj = this.expr(objNode);
        const objTy = seg.typeOf(objNode) as number;
        const expectsArray = objTy > 0 && isArrayLike(this.types, objTy);
        const idx = this.expr(readElemSetIndex(seg, node));
        const v = this.expr(readElemSetValue(seg, node));
        // the check throws after what the index and the value do (evaluation order)
        if (expectsArray && !isArrayLike(this.types, this.body.valueType(obj))) {
          obj = this.check(obj, objTy, false);
        }
        this.emit(OP_ELEM_SET, 0, obj, this.body.allocExtra([idx, v]));
        if (expectsArray && this.body.valueKind(obj) === VK_BLOCK_PARAM && this.b.cur >= 0) {
          const inst = this.body.lastInst(this.b.cur);
          if (inst >= 0) this.deferredElemChecks.push({ inst, objTy });
        }
        return v;
      }
      case HK_ARRAY_LIT: case HK_TUPLE_LIT: return this.arrayLit(n, ty);
      case HK_OBJECT_LIT: return this.objectLit(n, ty);
      case HK_STR_JOIN: {
        const parts: number[] = [];
        if (seg.flagsOf(n) === FLAG_JOIN_EVAL_PAIR) {
          const hints: number[] = [];
          for (let i = 0; i < 2; i++) {
            const part = readSliceAt(seg, n, i);
            if (seg.is(part, HK_CONVERT) && readConvertKind(seg, part) === CONV_COERCE_DEFAULT) {
              parts.push(this.expr(readConvertExpr(seg, part)));
              hints.push(CONV_COERCE_DEFAULT);
            } else {
              parts.push(this.expr(part));
              hints.push(0);
            }
          }
          for (let i = 0; i < 2; i++) parts[i] = this.toStr(parts[i]!, hints[i]!);
        } else {
          for (let i = 0; i < readSliceLen(seg, n); i++) parts.push(this.toStr(this.expr(readSliceAt(seg, n, i)), 0));
        }
        return this.emit(OP_STR_JOIN, ty, 0, this.list(parts));
      }
      case HK_CONVERT: {
        const node = seg.at(n, HK_CONVERT);
        const conv = readConvertKind(seg, node);
        const src = readConvertExpr(seg, node);
        // A brand assertion via number between two word types is a bitcast.
        // Materializing the intermediate number would round it on f32 targets.
        const targetRep = repOfType(this.types, ty);
        if (conv === CONV_CHECK && (targetRep === REP_I32 || targetRep === REP_U32) &&
            seg.is(src, HK_CONVERT) && this.types.getType(seg.typeOf(src))?.tag === TY_NUMBER) {
          const word = readConvertExpr(seg, src);
          const wordRep = repOfType(this.types, seg.typeOf(word));
          if (wordRep === REP_I32 || wordRep === REP_U32)
            return this.emit(OP_CONVERT_CHECK, ty, this.expr(word), ty);
        }
        const v = this.exprAs(src, ty);
        if (conv === CONV_COERCE_DEFAULT) return this.toStr(v, conv);
        if (conv === CONV_CHECK) {
          if ((seg.flagsOf(n) & FLAG_CONVERT_ASSERTED) !== 0 || !guardsTuple(this.types, ty)) return this.check(v, ty, true);
          return this.nonNull(v, ty);
        }
        const code = conv === CONV_WIDEN ? OP_CONVERT_WIDEN : conv === CONV_COERCE ? OP_CONVERT_COERCE : -1;
        if (code < 0) throw this.ice(n, `unknown HK_CONVERT kind ${conv}`);
        return this.emit(code, ty, v, ty);
      }
      case HK_CALL_DIRECT: return this.callDirect(n, ty);
      case HK_CALL_METHOD: {
        const recv = this.expr(asNodeId(seg.slotA(n)));
        const sel = this.mod.internString(seg.strings.get(asStrId(readCallRecvMember(seg, n))));
        // Flat arguments: with FLAG_CALL_SPREAD the last one is the array to spread; the dispatch adapter entry packs rest parameters by the implementation it hits
        return this.emit(OP_SEND, ty, recv, this.list(this.callArgs(n), [sel]), (seg.flagsOf(n) & FLAG_CALL_SPREAD) !== 0 ? SEND_SPREAD : 0);
      }
      case HK_CALL_SUPER: {
        // super.m(...): a direct call of the parent method with this method's self as receiver (call=[superMethodDef, args]); for a static
        // member of the parent the front end gives HK_CALL_DIRECT
        const def = this.defIdxOf(readCallRecvMember(seg, n));
        const recv = this.expr(asNodeId(seg.slotA(n)));
        return this.emit(OP_CALL, ty, def, this.list([recv, ...this.callArgs(n)]));
      }
      case HK_SUPER_CTOR: {
        // super(...): the constructor of the parent (call=[parent DefRef, args]) applied to self
        const recv = this.expr(asNodeId(seg.slotA(n)));
        const cls = this.defIdxOf(readCallRecvMember(seg, n));
        const args = this.callArgs(n);
        if ((seg.flagsOf(n) & FLAG_SUPER_FRESH) === 0) {
          const result = this.construct(n, cls, args, ty, recv);
          // A parent constructor whose body this module cannot see (dev: another module, e.g. std's EventTarget) may return a
          // replacement, so its call result becomes `this`; it keeps the derived class's type, or the derived constructor's own
          // field initializers (private ones included) would lower to by-name sets on the parent's type.
          const selfTy = this.body.valueType(recv);
          const receiver = result === recv || this.body.valueType(result) === selfTy ? result : this.emit(OP_CONVERT_CHECK, selfTy, result, selfTy);
          this.setCtorReceiver(receiver);
          return receiver;
        }
        // A repeated super(...): Construct runs the parent constructor completely on a new instance of the
        // receiver's class, after the arguments; BindThisValue then throws (t6-classes writes the throw after this call).
        // `self` is untouched. The new instance is of the class whose constructor this is (no new.target in the subset).
        const own = classDefOf(this.types, this.body.valueType(recv));
        if (own === undefined) throw this.ice(n, "repeated super(...) on a receiver without a class type");
        const fresh = this.emit(OP_CLASS_NEW, this.body.valueType(recv), this.mod.internDef(own), this.birth);
        return this.construct(n, cls, args, ty, fresh);
      }
      case HK_CALL_CLOSURE: {
        // FLAG_CALL_THIS (`.call / .apply / .bind / Reflect.apply` with a receiver): argument 0 is this_val
        const callee = this.expr(asNodeId(seg.slotA(n)));
        const sub = ((seg.flagsOf(n) & FLAG_CALL_THIS) !== 0 ? CALLC_THIS : 0) | ((seg.flagsOf(n) & FLAG_CALL_SPREAD) !== 0 ? CALLC_SPREAD : 0);
        return this.emit(OP_CALL_CLOSURE, ty, callee, this.list(this.callArgs(n)), sub);
      }
      case HK_NEW_DIRECT: {
        const cls = this.defIdxOf(seg.slotA(n));
        return this.construct(n, cls, this.callArgs(n), ty);
      }
      case HK_INTRINSIC: return this.intrinsic(n, ty);
      case HK_AWAIT: return lowerAwait(this, n, ty);
      case HK_YIELD: return lowerYield(this, n, ty);
      case HK_BLOCK_EXPR: {
        this.enterScope();
        const len = readHeadSliceLen(seg, n);
        this.exprSetupDepth++;
        for (let i = 0; i < len; i++) {
          this.stmt(readHeadSliceAt(seg, n, i));
          if (this.b.isDead) throw this.ice(n, "HK_BLOCK_EXPR statement ends control flow");
        }
        this.exprSetupDepth--;
        const result = this.expr(asNodeId(seg.slotA(n)));
        this.leaveScope();
        return result;
      }
      default:
        throw this.ice(n, `unsupported in dev: ${schemaOf(k as NodeKind).name}`);
    }
  }

  /** Declared type of a direct call target (a declaration of this module or an import, LocalTypeId). */
  calleeTypeOf(ref: number): number {
    const dref = asDefRef(ref);
    return isLocalDefRef(dref) ? this.seg.getDecl(defRefIndex(dref)).typeId as number : this.seg.getImport(defRefIndex(dref)).localTypeId as number;
  }

  private closure(n: NodeId, ty: number): number {
    const seg = this.seg;
    const ref = seg.slotA(n);
    const caps = this.exprs(n, (x) => readHeadSliceLen(seg, x), (x, i) => readHeadSliceAt(seg, x, i));
    const def = this.defIdxOf(ref);
    // A module-level function declaration without captures: a static closure in .rodata; an imported function value can only be a
    // top-level function of the other module. A class value (the `@new` factory closure of `typeof C`) is the same: every evaluation
    // of one class gives the same value (`k === A`, Map / Set keys)
    const topLevel = isLocalDefRef(asDefRef(ref)) ? this.scan.topLevelFuncs.has(defRefIndex(asDefRef(ref))) || classCtorOf(this.types, ty) !== undefined : true;
    if (caps.length === 0 && topLevel) return this.emit(OP_CLOSURE_STATIC, ty, def, 0);
    // A recursive local function captures itself: t6 writes an undefined placeholder there, with flags = slot number + 1; it is filled in after creation
    const self = seg.flagsOf(n);
    for (let i = 0; i < caps.length; i++) {
      if (i + 1 !== self) this.checkInitialValue(caps[i]!, seg.typeOf(readHeadSliceAt(seg, n, i)), "capture");
    }
    const clo = this.emit(OP_CLOSURE_MAKE, ty, def, this.list(caps, [this.birth]));
    if (self > 0) this.emit(OP_ENV_SET, 0, clo, this.body.allocExtra([self - 1, clo]));
    return clo;
  }

  /** A declared projection becomes a normal typed MIR function. Both the
   * synchronous caller and the isolate receiver call this same direct entry. */
  project(defIdx: number, declType: number, record: import("../../emit/runtime/rt-signature.ts").AbiRecord): MirFunc {
    const sig = funcSigOf(this.types, declType);
    if (sig === undefined || sig.params.length !== record.fields.length) throw new MirIce(this.seg.moduleKey, -1, "invalid record projection signature");
    this.b.newEntryBlock();
    const params = sig.params.map((p, i) => this.body.newValue(VK_PARAM, p.type, i));
    const keys = record.fields.map(field => this.mod.internString(field.name));
    let obj: number;
    if (record.projection === "class") {
      const cls = classDefOf(this.types, sig.ret);
      if (cls === undefined) throw new MirIce(this.seg.moduleKey, -1, "expected nominal record class");
      const info = this.view.classInfo(cls);
      if (!info || record.fields.some(f => !info.fields.some(field => field.name === f.name))) {
        throw new MirIce(this.seg.moduleKey, -1, "missing record class field");
      }
      obj = record.source === undefined ? this.emit(OP_CLASS_NEW, sig.ret, this.mod.internDef(cls), this.birth)
        : this.construct(asNodeId(0), this.mod.internDef(cls), [], sig.ret);
      for (let i = 0; i < params.length; i++) {
        this.emit(OP_PROP_SET, 0, obj, this.body.allocExtra([keys[i]!, params[i]!]));
      }
    } else {
      obj = this.emit(OP_OBJ_NEW, sig.ret, this.birth, this.list(params, [this.mod.internShape(keys)]));
    }
    this.b.ret(obj);
    return { defIdx, kind: FK_NORMAL, params, hasSelf: false, env: -1, localSlots: [], declType, retType: sig.ret, body: this.body };
  }

  private objectLit(n: NodeId, ty: number): number {
    const seg = this.seg;
    const names: string[] = [];
    const values: number[] = [];
    const len = readSliceLen(seg, n);
    for (let i = 0; i < len; i++) {
      const e = readSliceAt(seg, n, i);
      if (seg.kindOf(e) !== HK_OBJ_PROP) throw this.ice(e, `unsupported in dev: object literal entry ${schemaOf(seg.kindOf(e) as NodeKind).name} (accessors)`);
      names.push(seg.strings.get(asStrId(seg.slotB(e))));
      values.push(this.expr(asNodeId(seg.slotA(e))));
    }
    if (new Set(names).size !== names.length) throw this.ice(n, "object literal with duplicate keys");
    // The shape has only the keys written in the literal: optional members that the type also has take no slot, and writing them later
    // (like other dynamic keys) goes into the object's ext table (runtime object/ext.rs), in key order after the static keys
    // The slot order of a shape is the own key order (Object.keys, JSON serialization and console.log list by it): OrdinaryOwnPropertyKeys
    // lists array indices first (ascending), then the other keys in insertion (source) order. Values are already evaluated in source order; only the slots are sorted here
    const order = names.map((_, k) => k).sort((x, y) => {
      const ix = arrayIndexKey(names[x]!);
      const iy = arrayIndexKey(names[y]!);
      if (ix >= 0 && iy >= 0) return ix - iy;
      if (ix >= 0 || iy >= 0) return ix >= 0 ? -1 : 1;
      return x - y;
    });
    const shape = this.mod.internShape(order.map((k) => this.mod.internString(names[k]!)));
    return this.emit(OP_OBJ_NEW, ty, this.birth, this.list(order.map((k) => values[k]!), [shape]));
  }

  private unary(n: NodeId, ty: number): number {
    const node = this.seg.at(n, HK_UNARY);
    const op = readUnaryOp(this.seg, node);
    const operand = readUnaryOperand(this.seg, node);
    if (op === UOP_NOT) return this.emit(OP_BOOL_NOT, MTY_BOOLEAN, this.cond(operand), 0);
    if (op === UOP_VOID) {
      this.expr(operand);
      return this.emit(OP_CONST_UNDEF, ty, 0, 0);
    }
    if (op === UOP_TYPEOF) return this.emit(OP_TYPEOF, ty, this.expr(operand, "raw"), 0);
    if (op === UOP_IS_NULLISH) return this.emit(OP_NULLISH_TEST, MTY_BOOLEAN, this.expr(operand, "raw"), 0);
    const v = this.expr(operand);
    const cls = classOf(this.types, this.body.valueType(v));
    if (op === UOP_POS || op === UOP_NEG || op === UOP_BIT_NOT) {
      if (cls === CLS_BIGINT && op !== UOP_POS) {
        return this.bigPrim(op === UOP_NEG ? IN_BIG_NEG : IN_BIG_NOT, ty, [v]);
      }
      if (cls !== CLS_NUMBER) throw this.ice(n, "numeric unary coercion must be bound by t5");
      if (op === UOP_POS && checkedNarrow(this.types, this.body, v)) return v;
      return this.emit(OP_NUM_UNOP, ty, v, 0, op);
    }
    throw this.ice(n, `unsupported in dev: unary op ${op} on type class ${classOf(this.types, this.body.valueType(v))}`);
  }

  private binary(n: NodeId, ty: number): number {
    const seg = this.seg;
    const node = seg.at(n, HK_BINARY);
    const op = readBinaryOp(seg, node);
    const leftNode = readBinaryLeft(seg, node);
    const rightNode = readBinaryRight(seg, node);
    if (op === BOP_IN) {
      // A computed key (`k in o`) is already bound by the front end to std `@lang in` (lowerBinary in t5-calls); only constant string keys remain
      if (seg.kindOf(leftNode) !== HK_LIT_STR) throw this.ice(n, "computed-key `in` reached m1: the front end calls std's @lang in");
      const key = this.mod.internString(readLitStr(seg, seg.at(leftNode, HK_LIT_STR)));
      return this.emit(OP_PROP_HAS, MTY_BOOLEAN, this.expr(rightNode), key);
    }
    if (op === BOP_INSTANCEOF) {
      // The right side is a runtime class value (`k: typeof A`; for a statically named class the front end gives HK_INSTANCEOF): the program root takes the class it constructs by the type number of k
      const l = this.expr(leftNode);
      return this.emit(OP_INSTANCEOF_VALUE, MTY_BOOLEAN, l, this.expr(rightNode));
    }
    if (op === BOP_EQ || op === BOP_NE) {
      // Strict equality compares the Value in the slot directly (including an out-of-bounds undefined) and does not consume a flow-narrowed type.
      // This affects only direct local reads; an explicit HK_CONVERT is still checked.
      return this.emit(OP_STRICT_EQ, MTY_BOOLEAN, this.expr(leftNode, "raw"), this.expr(rightNode, "raw"), op);
    }
    let l = this.expr(leftNode);
    let r = this.expr(rightNode);
    let lc = classOf(this.types, this.body.valueType(l));
    let rc = classOf(this.types, this.body.valueType(r));
    if (op === BOP_ADD && classOf(this.types, ty) === CLS_STRING) return this.emit(OP_STR_CONCAT, ty, this.toStr(l, CONV_COERCE_DEFAULT), this.toStr(r, CONV_COERCE_DEFAULT));
    if (lc === CLS_BIGINT || rc === CLS_BIGINT) {
      // bigint arithmetic, bit operations and ordering lower to registry primitives; comparison with number uses the exact big.cmpNum
      // and compares with 0 (for a NaN x it gives NaN, so all four comparisons are false). TS forbids bigint/number arithmetic (TS2365), so none is mixed here
      const big = BIG_BINOPS.indexOf(op);
      if (lc === CLS_BIGINT && rc === CLS_BIGINT && big >= 0) return this.bigPrim(IN_BIG_ADD + big, ty, [l, r]);
      if (lc === CLS_BIGINT && rc === CLS_BIGINT && CMP_OPS.includes(op)) return this.bigPrim(IN_BIG_LT + CMP_OPS.indexOf(op), MTY_BOOLEAN, [l, r]);
      if (CMP_OPS.includes(op) && (lc === CLS_NUMBER || rc === CLS_NUMBER)) {
        const [a, x, cmp] = lc === CLS_BIGINT ? [l, r, op] : [r, l, CMP_SWAPPED[CMP_OPS.indexOf(op)]!];
        const c = this.bigPrim(IN_BIG_CMP_NUM, MTY_NUMBER, [a, x]);
        return this.emit(OP_NUM_CMP, MTY_BOOLEAN, c, this.emit(OP_CONST_NUM, MTY_NUMBER, 0, 0), cmp);
      }
    }
    // The front end does not write control-flow narrowing into the HK_LOCAL_GET type (in `if (x != null) n += x`, x is still `number | null`):
    // the checker has confirmed this is a number, so convert to number with a check (TypeError on failure)
    const numResult = classOf(this.types, ty) === CLS_NUMBER && NUM_BINOPS.includes(op);
    if ((numResult && (lc !== CLS_NUMBER || rc !== CLS_NUMBER)) ||
        (CMP_OPS.includes(op) && (lc === CLS_NUMBER) !== (rc === CLS_NUMBER))) {
      if (lc !== CLS_NUMBER) { l = this.emit(OP_CONVERT_CHECK, MTY_NUMBER, l, MTY_NUMBER); lc = CLS_NUMBER; }
      if (rc !== CLS_NUMBER) { r = this.emit(OP_CONVERT_CHECK, MTY_NUMBER, r, MTY_NUMBER); rc = CLS_NUMBER; }
    }
    if (lc === CLS_NUMBER && rc === CLS_NUMBER) {
      if (NUM_BINOPS.includes(op)) return this.emit(OP_NUM_BINOP, ty, l, r, op);
      if (CMP_OPS.includes(op)) return this.emit(OP_NUM_CMP, MTY_BOOLEAN, l, r, op);
    }
    if (lc === CLS_STRING && rc === CLS_STRING && CMP_OPS.includes(op)) return this.emit(OP_STR_CMP, MTY_BOOLEAN, l, r, op);
    throw this.ice(n, `unsupported in dev: binary op ${op} (type classes ${lc}, ${rc})`);
  }

  /** bigint literals and operators: registry primitives (big.* of `registry-defs.ts`, emitted only by emit/ir/m5-registry.ts). */
  private bigPrim(inId: number, ty: number, args: readonly number[]): number {
    return this.emit(OP_INTRINSIC, ty, INTR_REGISTRY_BASE + inId, this.list(args));
  }

  private logical(n: NodeId, ty: number): number {
    const node = this.seg.at(n, HK_LOGICAL);
    const op = readLogicalOp(this.seg, node);
    const leftNode = readBinaryLeft(this.seg, node);
    if (op === LOP_NULLISH) {
      // A narrowed local can still hold an out-of-bounds read. Check its
      // flow type only on the non-null edge below. Explicit casts still run.
      const l = this.expr(leftNode, "raw");
      const rhs = this.newBlock();
      const join = this.newBlock();
      const result = this.b.addExplicitParam(join, ty);
      const c = this.emit(OP_NULLISH_TEST, MTY_BOOLEAN, l, 0);
      const leftTy = this.seg.typeOf(leftNode) as number;
      if (leftTy > 0 && leftTy !== this.body.valueType(l)) {
        const nonNull = this.newBlock();
        this.b.br(c, rhs, nonNull);
        this.b.sealBlock(nonNull);
        this.b.cur = nonNull;
        const checked = this.check(l, leftTy, false);
        this.b.jump(join, [checked]);
      } else {
        this.b.br(c, rhs, join, [], [l]);
      }
      this.b.sealBlock(rhs);
      this.b.cur = rhs;
      const r = this.expr(readBinaryRight(this.seg, node));
      this.b.jump(join, [r]);
      this.b.sealBlock(join);
      this.b.cur = join;
      return result;
    }
    const l = this.expr(leftNode);
    const rhs = this.newBlock();
    const join = this.newBlock();
    const resultRep = repOfType(this.types, ty);
    const deferNarrow = resultRep !== REP_VALUE && repOfType(this.types, this.body.valueType(l)) !== resultRep;
    const result = this.b.addExplicitParam(join, deferNarrow ? MTY_UNKNOWN : ty);
    if (op === LOP_AND || op === LOP_OR) {
      const c = this.truthy(l);
      if (op === LOP_AND) this.b.br(c, rhs, join, [], [l]);
      else this.b.br(c, join, rhs, [l], []);
    } else {
      throw this.ice(n, `unknown logical op ${op}`);
    }
    this.b.sealBlock(rhs);
    this.b.cur = rhs;
    const r = this.expr(readBinaryRight(this.seg, node));
    this.b.jump(join, [r]);
    this.b.sealBlock(join);
    this.b.cur = join;
    return deferNarrow ? this.emit(OP_CONVERT_WIDEN, ty, result, ty, 0, F_CHECK_AT_USE) : result;
  }

  private condExpr(n: NodeId, ty: number): number {
    const node = this.seg.at(n, HK_COND);
    const c = this.cond(readCondTest(this.seg, node));
    const t = this.newBlock();
    const f = this.newBlock();
    const join = this.newBlock();
    const result = this.b.addExplicitParam(join, ty);
    this.b.br(c, t, f);
    this.b.sealBlock(t);
    this.b.sealBlock(f);
    this.b.cur = t;
    const tv = this.expr(readCondThen(this.seg, node));
    this.b.jump(join, [tv]);
    this.b.cur = f;
    const fv = this.expr(readCondElse(this.seg, node));
    this.b.jump(join, [fv]);
    this.b.sealBlock(join);
    this.b.cur = join;
    return result;
  }

  // ---- Statements ----

  enterScope(): void {
    if (this.scope) this.scope = { parent: this.scope, bindings: new Set() };
  }

  leaveScope(): void { this.scope = this.scope?.parent; }

  // A switch owns one lexical environment, but each case has a dispatch
  // edge and may also have a fall-through edge. Use Braun SSA for the
  // initialized bit and the optional value. The latter must admit undefined
  // even for a number or a reference on the path bypassing the declaration.
  private switchBindings: Set<number> | undefined;

  switchBinding(bind: number, site: number): void {
    (this.switchBindings ??= new Set()).add(bind);
    this.describe(bind, site);
    this.b.declareVar(-2 * bind, MTY_UNKNOWN);
    this.b.declareVar(-2 * bind - 1, MTY_BOOLEAN);
    this.b.writeVar(-2 * bind, this.b.cur, this.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
    this.b.writeVar(-2 * bind - 1, this.b.cur, this.emit(OP_CONST_BOOL, MTY_BOOLEAN, 0, 0));
  }

  private describe(bind: number, site: number): void {
    if (!this.body.debugOrigins) return;
    const rec = this.seg.getBind(asBindingId(bind));
    const slot = this.ehSlots.get(bind)?.slot;
    const reason = this.captures?.has(bind) ? "capture" : boxInnerOf(this.types, rec.typeId) !== undefined ? "box" :
      (rec.kindAndFlags & 0xff) === BIND_CONST ? "const" : slot === undefined ? "ssa" : "non-scalar";
    const name = this.body.debugOrigins.get(bind)?.name ?? rec.name;
    this.body.debugOrigins.set(bind, { name, site, reason, ...(slot !== undefined && reason === "non-scalar" && { slot }) });
    this.scope?.bindings.add(bind);
  }

  initialized(bind: number, site = this.b.site): void {
    if (this.switchBindings?.has(bind)) {
      this.b.writeVar(-2 * bind - 1, this.b.cur, this.emit(OP_CONST_BOOL, MTY_BOOLEAN, 1, 0));
    } else this.describe(bind, site);
  }

  poll(): void {
    if (!this.scope) return;
    const locals: number[] = [], guards: number[] = [];
    const locations = new Map<number, DebugLocation>();
    let hole = -1;
    for (let s: DebugScope | undefined = this.scope; s; s = s.parent) {
      for (const id of s.bindings) {
        const slot = this.captures?.get(id);
        const rec = this.seg.getBind(asBindingId(id));
        const type = rec.typeId;
        const switched = this.switchBindings?.has(id);
        if (slot !== undefined && this.env < 0) this.env = this.body.newValue(VK_PARAM, MTY_UNKNOWN, -1);
        let guard = switched ? this.b.readVar(-2 * id - 1) : -1;
        const inner = boxInnerOf(this.types, type);
        const value = slot !== undefined ? this.emit(OP_ENV_GET, type, this.env, slot) :
          switched && !this.ehSlots.has(id) ? this.b.readVar(-2 * id) : this.readLocal(id, 0);
        let local = value;
        if (inner !== undefined) {
          const initializedBox = (content: number): number => {
            if ((rec.kindAndFlags & BIND_FLAG_TDZ) === 0) return guard;
            const def = this.view.langItem("tdzHole");
            if (!def) throw new Error("missing TDZ hole for captured binding");
            // A conditional read must not cache a value outside its dominator.
            const sentinel = hole >= 0 ? hole : this.emit(OP_CALL, MTY_UNKNOWN, this.mod.internDef(def), this.list([]));
            if (!switched) hole = sentinel;
            return this.emit(OP_STRICT_EQ, MTY_BOOLEAN, content, sentinel, BOP_NE);
          };
          if (switched) {
            // Never dereference a box on an edge that skipped its allocation.
            const read = this.newBlock(), join = this.newBlock();
            const result = this.b.addExplicitParam(join, MTY_UNKNOWN);
            const present = this.b.addExplicitParam(join, MTY_BOOLEAN);
            const absent = this.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0);
            this.b.br(guard, read, join, [], [absent, guard]);
            this.b.sealBlock(read);
            this.b.cur = read;
            const box = this.emit(OP_CONVERT_CHECK, type, value, type);
            const content = this.emit(OP_BOX_GET, inner, box, 0);
            this.b.jump(join, [content, initializedBox(content)]);
            this.b.sealBlock(join);
            this.b.cur = join;
            local = result;
            guard = present;
          } else {
            local = this.emit(OP_BOX_GET, inner, value, 0);
            guard = initializedBox(local);
          }
        }
        locations.set(id, { operand: locals.length, guard: guard < 0 ? -1 : guards.length });
        locals.push(local);
        if (guard >= 0) guards.push(guard);
      }
    }
    for (const [id, loc] of locations) if (loc.guard >= 0) locations.set(id, { operand: loc.operand, guard: locals.length + loc.guard });
    this.body.debugLocations!.set(this.body.instCount, locations);
    locals.push(...guards);
    if (this.catchDepth > 0) this.body.debugCaught!.add(this.body.instCount);
    this.body.debugScopes!.set(this.body.instCount, this.scope);
    // The site id is local to this function. The source offset travels independently
    // in instSites through corosplit and instantiation, even for coincident sites.
    this.emit(OP_DBG_SAFEPOINT, 0, this.body.instCount, this.list(locals));
  }

  stmt(n: NodeId): void {
    if (this.b.isDead || n === 0) return;
    const seg = this.seg;
    const k = seg.kindOf(n);
    this.b.site = seg.posOf(n);
    if (k !== HK_BLOCK && k !== HK_LOOP && this.b.site >= 0 && this.exprSetupDepth === 0) this.poll();
    switch (k) {
      case HK_BLOCK: {
        this.enterScope();
        const label = seg.flagsOf(n);
        let exit = -1;
        if (label !== 0) {
          exit = this.newBlock();
          this.jumps.push({ label, breakTo: exit, continueTo: -1, kind: "block", finallyDepth: this.finallies.length });
        }
        const len = readSliceLen(seg, n);
        for (let i = 0; i < len; i++) this.stmt(readSliceAt(seg, n, i));
        this.leaveScope();
        if (exit >= 0) {
          this.jumps.pop();
          this.b.jump(exit);
          this.finishJoin(exit);
        }
        return;
      }
      case HK_EXPR_STMT: this.expr(asNodeId(seg.slotA(n))); return;
      case HK_LET: {
        const node = seg.at(n, HK_LET);
        const bind = readLetBinding(seg, node) as number;
        const init = readLetInit(seg, node);
        const rec = seg.getBind(asBindingId(bind));
        const v = init !== 0 ? this.exprAs(init, rec.typeId) : this.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0);
        // Plain SSA may take a placeholder before the assignment. A captured non-null binding must already be boxed by T6.
        if (init === 0 && (rec.kindAndFlags & BIND_FLAG_CAPTURED) !== 0)
          this.checkInitialValue(v, rec.typeId, "captured declaration");
        this.writeLocal(bind, v, init !== 0);
        this.initialized(bind, seg.posOf(n));
        return;
      }
      case HK_IF: {
        const node = seg.at(n, HK_IF);
        const c = this.cond(readIfCond(seg, node));
        const t = this.newBlock();
        const elseStmt = readIfElse(seg, node);
        const f = elseStmt !== 0 ? this.newBlock() : -1;
        const join = this.newBlock();
        this.b.br(c, t, f >= 0 ? f : join);
        this.b.sealBlock(t);
        this.b.cur = t;
        this.stmt(readIfThen(seg, node));
        this.b.jump(join);
        if (f >= 0) {
          this.b.sealBlock(f);
          this.b.cur = f;
          this.stmt(elseStmt);
          this.b.jump(join);
        }
        this.finishJoin(join);
        return;
      }
      case HK_LOOP: this.loop(n); return;
      case HK_SWITCH: lowerSwitch(this, n); return;
      case HK_TRY: lowerTry(this, n); return;
      case HK_BREAK: case HK_CONTINUE: lowerBreak(this, n, k === HK_BREAK); return;
      case HK_RETURN: {
        const e = asNodeId(seg.slotA(n));
        const v = this.kind === FK_CTOR ? this.ctorResult(e) : e !== 0 ? this.exprAs(e, this.retType) : -1;
        // `return v` in an async generator awaits v first (ECMAScript ReturnStatement evaluation)
        lowerReturn(this, v >= 0 && this.coro?.kind === CORO_AGEN ? awaitValue(this, v) : v);
        return;
      }
      case HK_THROW: {
        const arg = asNodeId(seg.slotA(n));
        const val = this.expr(arg);
        const pos = seg.posOf(arg);
        this.b.site = pos > 0 ? pos : seg.posOf(n);
        this.b.throwValue(val);
        return;
      }
      default:
        if ((schemaOf(k as NodeKind).category & 1) !== 0) { this.expr(n); return; }
        throw this.ice(n, `unsupported in dev: ${schemaOf(k as NodeKind).name}`);
    }
  }

  /** A join block: sealed once all predecessors are known; without predecessors it is dead code. */
  finishJoin(join: number): void {
    this.b.sealBlock(join);
    if (this.b.predsOf(join).length === 0) {
      this.body.unlinkBlock(join);
      this.b.cur = -1;
    } else {
      this.b.cur = join;
    }
  }

  private loop(n: NodeId): void {
    const seg = this.seg;
    const node = seg.at(n, HK_LOOP);
    const label = readLoopLabel(seg, node) as number;
    const condNode = readLoopCond(seg, node);
    const update = readLoopUpdate(seg, node);
    const bodyNode = readLoopBody(seg, node);
    const doWhile = seg.flagsOf(n) === FLAG_LOOP_DO_WHILE;
    const header = this.newBlock();
    const exit = this.newBlock();
    const depth = this.finallies.length;
    this.b.jump(header);
    this.b.cur = header;
    // All backedges (including continue and empty infinite loops) target this header.
    this.poll();
    if (doWhile) {
      const condBlock = this.newBlock();
      this.jumps.push({ label, breakTo: exit, continueTo: condBlock, kind: "loop", finallyDepth: depth });
      this.stmt(bodyNode);
      this.jumps.pop();
      this.b.jump(condBlock);
      this.b.sealBlock(condBlock);
      if (this.b.predsOf(condBlock).length > 0) {
        this.b.cur = condBlock;
        if (condNode !== 0) this.b.br(this.cond(condNode), header, exit);
        else this.b.jump(header);
      } else {
        this.body.unlinkBlock(condBlock);
      }
      this.b.sealBlock(header);
      this.finishJoin(exit);
      return;
    }
    if (condNode !== 0) {
      const bodyBlock = this.newBlock();
      // Keep the traditional exit-first guard for both indexed and classic for loops.
      // This preserves the fallthrough body layout while continue still targets the update.
      const test = this.cond(condNode);
      if (seg.flagsOf(n) === FLAG_LOOP_FOR) this.b.br(this.emit(OP_BOOL_NOT, MTY_BOOLEAN, test, 0), exit, bodyBlock);
      else this.b.br(test, bodyBlock, exit);
      this.b.sealBlock(bodyBlock);
      this.b.cur = bodyBlock;
    }
    const cont = update !== 0 ? this.newBlock() : header;
    this.jumps.push({ label, breakTo: exit, continueTo: cont, kind: "loop", finallyDepth: depth });
    this.stmt(bodyNode);
    this.jumps.pop();
    this.b.jump(cont);
    if (update !== 0) {
      this.b.sealBlock(cont);
      if (this.b.predsOf(cont).length > 0) {
        this.b.cur = cont;
        this.stmt(update);
        this.b.jump(header);
      } else {
        this.body.unlinkBlock(cont);
      }
    }
    this.b.sealBlock(header);
    this.finishJoin(exit);
  }
}

/** Type class of a number / string / boolean literal node (constant-global reads, SEC_DECLS.literalInit). */
const LIT_CLASS: ReadonlyMap<number, number> = new Map<number, number>([[HK_LIT_NUM, CLS_NUMBER], [HK_LIT_STR, CLS_STRING], [HK_LIT_BOOL, CLS_BOOLEAN]]);

const FUNC_DECL_KINDS: readonly number[] = [DECL_FUNC, DECL_METHOD, DECL_CTOR, DECL_GETTER, DECL_SETTER];

/** `lowerModuleHirToMir1(hirSeg, view)`: MIR₁ of all functions of this module and `<module_init>` (not compacted). */
export function lowerModuleHirToMir1(seg: ReadableSeg, view: ProgramView, selected?: ReadonlySet<string>): MirModule {
  const calls = view.overloads?.get(seg.moduleKey)?.calls;
  const types = seg.types; // a segment sealed in the same process reuses the live tables of t2..t6 directly
  const mod = new MirModule(seg.moduleKey, types);
  mod.lineStarts = seg.lineStarts;
  const scan = { ...scanModule(seg, types), calls, arrayCtor: view.stdConstructor?.("Array") };
  for (const g of scan.tdzGlobals) mod.tdzGlobals.add(g);
  // Exported globals: the TDZ check of an importer (which in a cycle may read before this module initializes) must see this module's writes, whoever imports
  for (let i = 0; i < seg.exportCount; i++) {
    const e = seg.getExport(i);
    if (e.reexportModule !== undefined || !isLocalDefRef(e.targetDef)) continue;
    if (seg.getDecl(defRefIndex(e.targetDef)).kind === DECL_GLOBAL) mod.tdzGlobals.add(seg.resolveDefKey(e.targetDef));
  }
  // The same for the slots that say a class has been declared (the only hidden globals, t6-classes.ts): an importer checks the one of an exported class.
  for (let i = 0; i < seg.declCount; i++) {
    const d = seg.getDecl(i);
    if (d.kind === DECL_GLOBAL && (d.flags & DECL_FLAG_HIDDEN) !== 0) mod.tdzGlobals.add(seg.resolveDefKey(makeLocalDefRef(i)));
  }
  for (let i = 0; i < seg.declCount; i++) {
    const decl = seg.getDecl(i);
    if (decl.bodyNode === 0) {
      if (decl.kind === DECL_FUNC && view.projections?.size) {
        const def = makeDefKey(seg.moduleKey, decl.declPath);
        const record = view.projections.get(def);
        if (record !== undefined && (selected === undefined || selected.has(def))) {
          const fl = new FuncLowerer(view, seg, types, mod, scan, FK_NORMAL);
          mod.funcs.push(fl.project(mod.internDef(def), decl.typeId as number, record));
        }
      }
      continue;
    }
    if (decl.kind === DECL_FIELD || decl.kind === DECL_GLOBAL) {
      throw new MirIce(seg.moduleKey, seg.posOf(decl.bodyNode), `unsupported in dev: initializer body on decl kind ${decl.kind} (${decl.declPath})`);
    }
    if (!FUNC_DECL_KINDS.includes(decl.kind)) continue;
    const def = makeDefKey(seg.moduleKey, decl.declPath);
    if (selected !== undefined && !selected.has(def)) continue;
    const isStatic = (decl.flags & DECL_FLAG_STATIC) !== 0;
    const kind: FuncKind = decl.kind === DECL_CTOR ? FK_CTOR : decl.kind === DECL_FUNC || isStatic ? FK_NORMAL : FK_METHOD;
    // `function (this: T, …)` and static methods / accessors that use this (T = typeof C): this is the first parameter of the direct
    // entry (type T); the closure adapter entry unpacks this_val by T
    // The receiver of a method is of its class, also when the body never reads `this`: an inlined call checks its receiver by this type.
    const thisType = decl.kind === DECL_FUNC || isStatic ? funcThisTypeOf(types, decl.typeId as number)
      : decl.ownerDecl >= 0 ? seg.getDecl(decl.ownerDecl).typeId as number : 0;
    const hasSelf = kind === FK_METHOD || kind === FK_CTOR || thisType !== 0;
    const usesThis = hasSelf && (bodyUsesThis(seg, decl.bodyNode) || bodyUsesThis(seg, decl.parameterInit));
    const sig = funcSigOf(types, decl.typeId as number);
    const retType = sig !== undefined ? sig.ret : MTY_VOID;
    const defIdx = mod.internDef(def);
    if ((decl.flags & (DECL_FLAG_ASYNC | DECL_FLAG_GENERATOR)) !== 0) {
      // Coroutine: start function (the original DefKey) + step function (m1-lower-coro.ts, m1-corosplit.ts)
      const fns = lowerCoroutine((k) => new FuncLowerer(view, seg, types, mod, scan, k), i, kind, retType, defIdx, thisType);
      mod.funcs.push(...fns.map((f) => (f.defIdx === defIdx ? { ...f, usesThis } : f)));
      continue;
    }
    const fl = new FuncLowerer(view, seg, types, mod, scan, kind);
    fl.selfType = kind === FK_CTOR ? retType : thisType;
    mod.funcs.push({ ...fl.lower(defIdx, i, hasSelf, retType, decl.bodyNode), usesThis });
  }
  const initDef = makeDefKey(seg.moduleKey, INIT_DECL_PATH);
  if (!scan.asyncInit && selected !== undefined && !selected.has(initDef)) return mod;
  const initIdx = mod.internDef(initDef);
  if (scan.asyncInit) mod.funcs.push(...lowerAsyncInit((kind) => new FuncLowerer(view, seg, types, mod, scan, kind), initIdx, INIT_DECL_PATH));
  else mod.funcs.push(new FuncLowerer(view, seg, types, mod, scan, FK_INIT).lower(initIdx, -1, false, MTY_VOID, asNodeId(0), seg.roots));
  return mod;
}

/** The number of a property key that is an array index (canonical decimal, below 2^32 - 1), else -1 (ECMAScript §6.1.7 array index). */
export function arrayIndexKey(key: string): number {
  if (key.length === 0 || key.length > 10 || (key.length > 1 && key.charCodeAt(0) === 48)) return -1;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c < 48 || c > 57) return -1;
  }
  const n = Number(key);
  return n < 4294967295 ? n : -1;
}
