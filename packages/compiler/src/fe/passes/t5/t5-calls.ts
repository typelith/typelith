import { FLAG_WORKER_ENTRY, isReservedKey } from "../../../hir/ids.ts";
// @typelith/compiler/fe t5-bind structured library binding and call / member / spread typing pass (exports runT5Bind).
// Eliminates all 9 target TIR node kinds in place on WorkSeg (TK_REGEX, TK_PRIVATE_NAME, TK_SUPER_PROP,
// TK_DELETE, TK_DYNAMIC_IMPORT, TK_OBJ_SPREAD, TK_OBJ_METHOD, TK_SPREAD, TK_CALL), and also does the static desugaring of this-preserving .call/.apply/.bind/Reflect.apply,
// typing of compound component callable objects, static-class TK_NEW -> HK_NEW_DIRECT, static tuple HK_ARRAY_LIT -> HK_TUPLE_LIT upgrade and dictionary / byte view read/write splitting.
// Enum member reads `E.A` are not folded here: the checker writes the member constant at the read (enumMember in checker/tir/expressions.ts) and an enum object as a value is rejected (TSS8001),
// so the receiver of a member read here is never an enum object; guessing a member by the property's value type would fold `box.A` (box: { A: E }) wrongly into E.A.
// The shared base and member access (#private / super.x / delete) are in t5-base.ts (T5Base), container constructs (regex / template / dynamic import /
// object and array literals / spread / Object.assign) in t5-containers.ts (T5Containers); this file is calls, new and read/write splitting (T5Binder).
// No node:* dependency, no guessing by name prefix or regex, no TS enum, no constructor parameter properties, no mutable module state.

import { structuralFold, objectBrand } from "../../structure.ts";
import { TSS1088 } from "../../diag.ts";
import { PLATFORM_MODULE_TABLE } from "../../spec/module-keys.ts";
import {
  NO_DEF, NO_NODE, NO_TYPE, asBindingId, asDefRef, asExprId, asLocalTypeId, asNodeId, asStmtId, asStrId, makeDefKey, splitDefKey, type DefKey,
  type DefRef, type ExprId, type LocalTypeId, type ModuleKey, type NodeId, type StmtId, type StrId,
} from "../../../hir/ids.ts";
import {
  readSliceLen, readLitBool, readSliceAt, forEachChild, withNodeOrigin, inferExprType,
  mapChildrenInPlace, readPropSetNameId, readPropSetObject, readPropSetValue, readElemSetObject, readElemSetIndex, readElemSetValue, readSetTargetType, readBinaryLeft, readBinaryOp, readBinaryRight, readConvertExpr, readElemIndex, readElemObject,
  readHeadSliceAt, readHeadSliceLen, readPropNameId, readPropObject,
  readLitNum, readLitStr, copyCallArgs, copyCallTypeArgs,
} from "../../../hir/tree/ops.ts";
import {
  BOP_ADD, BOP_LT, BOP_LE, BOP_GT, BOP_GE, HK_UNARY, UOP_POS, UOP_NEG, UOP_BIT_NOT, UOP_NOT, FLAG_PURE_CALL, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY, HK_CALL_DIRECT, HK_NEW_DIRECT, HK_CALL_CLOSURE, HK_CALL_METHOD, HK_EXPR_STMT, FLAG_PROP_SET_PRIVATE, FLAG_PROP_SET_STATIC_DATA, FLAG_PROP_SET_SUPER, HK_PROP_SET, HK_ELEM_SET, BOP_IN, CONV_COERCE, CONV_CHECK, CONV_WIDEN, FLAG_CALL_OPEN_KEY, FLAG_CALL_SPREAD, FLAG_CALL_THIS, HK_ARRAY_LIT, HK_OBJ_ACCESSOR, HK_BINARY, HK_ELEM, HK_GLOBAL_GET, HK_LIT_NULL, HK_LIT_BOOL, HK_LIT_NUM, HK_LIT_STR,
  CONV_COERCE_DEFAULT, FLAG_JOIN_EVAL_PAIR, HK_STR_JOIN, HK_BLOCK, HK_CONVERT, HK_LET, HK_OBJ_PROP, HK_RETURN,
  HK_OBJECT_LIT, HK_PROP, HK_CLOSURE, HK_SUPER_CTOR, HK_THIS, NK_NONE, TK_ARROW_FN, TK_ASSIGN, TK_CALL, TK_CLASS_DECL,
  TK_CLASS_EXPR, TK_DELETE, TK_DYNAMIC_IMPORT, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, TK_NEW, TK_OBJ_METHOD,
  TK_OBJ_SPREAD, TK_PRIVATE_NAME, TK_REGEX, TK_SPREAD, TK_SUPER_PROP, VAR_CONST, type ConvKind,
} from "../../../hir/schema.ts";
import {
  DECL_FLAG_AMBIENT, BIND_CLASS, BIND_FUNC, BIND_IMPORT, BIND_PARAM, DECL_FUNC, DECL_GETTER, DECL_METHOD, IMP_NAMESPACE, defRefIndex, isImportDefRef, isLocalDefRef,
  type WorkSeg,
  DECL_FIELD,
  DECL_FLAG_STATIC,
  DECL_IFACE,
} from "../../../hir/tree/segment.ts";
import { isSubtypeOf } from "../../../hir/types/subtype-driver.ts";
import { LIT_BOOLEAN, MEM_OPTIONAL, LIT_STRING, TY_STRING, TY_TEMPLATE, LIT_NUMBER, LIT_BIGINT, TY_NUMBER, TY_BIGINT, TY_LIT, TY_ARRAY, TY_TUPLE, TY_CLASS, TY_IFACE, TY_OBJECT, TY_POLY_THIS, TY_FUNC, TY_UNION, TY_UNKNOWN, TY_NEVER, TY_TPARAM, TY_MACHINE, MACH_U32, TypeTable, literalMembers } from "../../../hir/types/types.ts";
import { DECL_SUPER, type ProgramIndex } from "../../assemble/program.ts";
import { nativeKeyOp } from "../../assemble/open-keys.ts";
import {
  INTR_ARRAY_FILL, INTR_ARRAY_LEN, LANG_BOUND_FUNCTION, LANG_GET_PROPERTY, LANG_IN, LANG_REFLECT_HAS_MEMBER, LANG_REFLECT_REQUIRE_OBJECT, LANG_SET_PROPERTY, LANG_REGEX_FROM_PATTERN, LANG_SHADOWED, typedArrayAccessLang,
  resolveDirectStaticFuncTargetInProgram, resolveMemberIntrinsicInProgram, type IntrinsicBindSpec,
} from "./t5-libbind.ts";
import {
  isBigIntType, isNumberType, isStringLikeLocalType, hasDeclaredDataProperty, extractExpandedSigPlan, isCallableTypeInProgram, isStaticPropOnCallableReceiver,
  isStaticArrayOrTupleType,
} from "../../shared/typemodel.ts";
import { lookupPrivateAccessorOrMethodInProgram, namespaceExportInProgram, resolveMember, type MemberResolution, resolveStaticNewClassInProgram, staticDeclTakesThis, superChainIsClosedInProgram } from "./t5-members.ts";
import {
  extractVoidSideEffectExprInSeg,
  isNullishOrVoidThisArgInSeg, isSameOriginReceiverInSeg, isStaticNullOrUndefInSeg,
} from "./t5-segutil.ts";
import { isEffectFreeToDrop, skipWiden, trustedInvocation } from "../../shared/eval-order.ts";
import { firstSigOf, planBoundArrow, type BoundArrowPlan } from "./t5-calls-bind.ts";
import { langConcat, langSlice, markSelectorKey } from "./t5-lang.ts";
import { invocation, type Invocation } from "./t5-thiscalls.ts";
import { fitArgsToSignature, fitFresh, returnTargetOf } from "./t5-ctxtype.ts";
import {
  REST_FLAT, REST_KEEP, REST_PACK, REST_PACK_ALWAYS, isLibAmbientCallSite, packRestArgs, restParamOf, type RestMode,
} from "./t5-rest.ts";
import { type SynthLocal, type T5BindOptions, type T5BindStats } from "./t5-base.ts";
import { T5Containers, typedArrayIndexString } from "./t5-containers.ts";
import { OBJECT_PART, StdBinder, type StdImpl } from "./t5-stdbind.ts";
import { pushAll } from "../../../hir/tree/arrays.ts";

export type { T5BindOptions, T5BindStats } from "./t5-base.ts";


// ---- 3. T5Binder, the core resolver (instance state only, no mutable module state) ----

/** The inner call of `.bind` has no type arguments (the call site's type arguments belong to bind, not to the bound function) */
const NO_TARGS: readonly LocalTypeId[] = [];

class T5Binder extends T5Containers {
  /** lib → std binding (when the program closure has std, t5-stdbind.ts): calls / new / reads are bound to std implementations while lowering */
  private readonly std: StdBinder | undefined;
  /** `return` landing types of the functions being lowered, innermost first (returnTargetOf; NO_TYPE types nothing) */
  private readonly returnTargets: LocalTypeId[] = [];
  private readonly usedBindings = new Set<number>();

  constructor(work: WorkSeg, typeTable: TypeTable, program: ProgramIndex, opts: T5BindOptions | undefined) {
    super(work, typeTable, program, opts);
    const sharedAliases = opts?.stdBind?.libModules === this.intrinsicLookup.libModules ? (this.intrinsicLookup.aliases as Map<number, string>) : undefined;
    this.std = opts?.stdBind !== undefined ? new StdBinder(work, typeTable, program, opts.stdBind, this.ed, this.lang, this.importer, sharedAliases) : undefined;
  }

  override run(): T5BindStats {
    const work = this.work, stack: NodeId[] = [], seen = new Uint8Array(work.nodeCount);
    for (let i = 0; i < work.rootCount(); i++) { const r = work.rootAt(i); if (r !== NO_NODE) stack.push(r); }
    for (let i = 0; i < work.declCount; i++) {
      const d = work.getDecl(i);
      if (d.parameterInit !== NO_NODE) stack.push(d.parameterInit);
      if (d.bodyNode !== NO_NODE) stack.push(d.bodyNode);
    }
    const pushChild = (c: NodeId): void => { if (c > 0 && c < seen.length && seen[c] === 0) stack.push(c); };
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (n <= 0 || n >= seen.length || seen[n] !== 0) continue;
      seen[n] = 1;
      if (work.kindOf(n) === TK_IDENT) this.usedBindings.add(work.slotA(n));
      forEachChild(work, n, pushChild);
    }
    if (work.exportCount > 0) {
      const exportedDefs = new Set<number>(); // detour-ok: O(E + B) exported DefRef lookup replacing O(E * B) nested scan
      for (let i = 0; i < work.exportCount; i++) exportedDefs.add(work.getExport(i).targetDef as number);
      for (let b = 1; b <= work.bindCount; b++) if (exportedDefs.has(work.getBind(asBindingId(b)).ownerOrDef)) this.usedBindings.add(b);
    }
    const stats = super.run();
    this.std?.retargetImports(); // implementations of lib globals themselves: other references (values, classes in types) are retargeted with the imports
    return stats;
  }

  /** A fresh array / object literal (already lowered) landing on target: typed by the target (t5-ctxtype.ts; done on the spot at this pass's landing sites) */
  protected fitContext(expr: NodeId, target: LocalTypeId): void {
    if (target !== NO_TYPE) fitFresh(this.work, this.typeTable, expr, target);
  }

  /** Function node: `return` in its body (not in nested functions) and expression bodies are typed by the return type */
  protected visitFunction(id: NodeId): NodeId {
    const work = this.work;
    const rawDef = work.slotA(id);
    if (rawDef > 0) {
      const ref = asDefRef(rawDef);
      if (isLocalDefRef(ref)) {
        const dIdx = defRefIndex(ref);
        if (dIdx >= 0 && dIdx < work.declCount && !this.visitedParamInits.has(dIdx)) {
          this.visitedParamInits.add(dIdx);
          const init = work.getDecl(dIdx).parameterInit;
          if (init !== NO_NODE) {
            const nextInit = asStmtId(this.visitNode(init));
            if (nextInit !== init) work.setDeclParameterInit(ref, nextInit);
          }
        }
      }
    }
    const ret = returnTargetOf(work, this.typeTable, id);
    this.returnTargets.push(ret);
    try {
      mapChildrenInPlace(work, id, (child) => this.visitNode(child));
    } finally {
      this.returnTargets.pop();
    }
    if (ret !== NO_TYPE && readHeadSliceLen(work, id) > 0) {
      const body = readHeadSliceAt(work, id, 0);
      const bk = work.kindOf(body);
      if (bk !== HK_BLOCK && bk !== HK_RETURN) this.fitContext(body, ret); // expression body
    }
    return id;
  }

  /** Landing sites (`HK_LET` initializer, `return` value, operand of an `as` assertion) are typed by the landing type after the subtree is lowered */
  protected fitLanding(id: NodeId): void {
    const work = this.work;
    const k = work.kindOf(id);
    if (k === HK_LET) {
      const b = work.slotB(id);
      if (b > 0 && b <= work.bindCount) this.fitContext(work.slotA(id) as NodeId, work.getBind(asBindingId(b)).typeId);
    } else if (k === HK_RETURN) {
      const ret = this.returnTargets[this.returnTargets.length - 1];
      if (ret !== undefined) this.fitContext(work.slotA(id) as NodeId, ret);
    } else if (k === HK_CONVERT) {
      this.fitContext(readConvertExpr(work, work.at(id, HK_CONVERT)) as NodeId, work.typeOf(id)); // `({ a: 1 } as Props)`
    } else if (k === TK_ASSIGN) {
      const lhs = work.slotA(id) as NodeId;
      const target = work.slotA(lhs) > 0 && work.slotA(lhs) <= work.bindCount
        ? work.getBind(asBindingId(work.slotA(lhs))).typeId
        : work.typeOf(lhs);
      this.fitContext(work.slotB(id) as NodeId, target);
    }
  }

  visitNode(id: NodeId): NodeId {
    if (id === NO_NODE) return NO_NODE;
    const kind = this.work.kindOf(id);
    if (kind === NK_NONE) return id;

    let result: NodeId;
    switch (kind) {
      case TK_CLASS_DECL:
      case TK_CLASS_EXPR: result = this.visitClassLike(id); break;
      case TK_IDENT: result = this.lowerNamespaceIdent(id); break;
      case TK_REGEX: result = this.lowerRegex(id); break;
      case TK_PRIVATE_NAME: result = this.lowerPrivateNameRead(id); break;
      case TK_SUPER_PROP: result = this.lowerSuperPropRead(id); break;
      case TK_DELETE: result = this.lowerDelete(id); break;
      case TK_DYNAMIC_IMPORT: result = this.lowerDynamicImport(id); break;
      case TK_OBJ_METHOD: result = this.lowerObjMethod(id); break;
      case HK_OBJECT_LIT: result = this.lowerObjectLit(id); break;
      case HK_ARRAY_LIT: result = this.lowerArrayLit(id); break;
      case TK_CALL:
      case TK_NEW: {
        const hint = this.work.flagsOf(id) & FLAG_PURE_CALL;
        result = kind === TK_CALL ? this.lowerCall(id) : this.lowerNew(id);
        const k = this.work.kindOf(result);
        if (hint && (k === HK_CALL_DIRECT || k === HK_NEW_DIRECT || k === HK_CALL_CLOSURE || k === HK_CALL_METHOD || k === TK_NEW)) {
          this.work.setFlags(result, this.work.flagsOf(result) | hint);
        }
        break;
      }
      case HK_EXPR_STMT: {
        const expr = this.visitExpr(asExprId(this.work.slotA(id)));
        this.work.setSlotA(id, expr);
        const effects = this.droppedCallEffects(expr);
        if (effects !== undefined) {
          result = this.ed.block(effects.map(arg => this.ed.exprStmt(arg)));
          this.work.freeNode(expr); this.work.freeNode(id);
          break;
        }
        result = id;
        break;
      }
      case HK_SUPER_CTOR: result = this.lowerSuperCtor(id); break;
      case HK_BINARY: result = this.lowerBinary(id); break;
      case HK_UNARY: {
        const operand = this.visitExpr(asExprId(this.work.slotA(id)));
        const op = this.work.slotB(id);
        const type = inferExprType(this.work, operand);
        const bigint = isBigIntType(this.typeTable, type);
        // The checker types `-x` as number for `x: T extends bigint`; the value is a bigint.
        if (bigint && (op === UOP_NEG || op === UOP_BIT_NOT) && !isBigIntType(this.typeTable, this.work.typeOf(id))) this.work.setType(id, this.typeTable.internBigInt());
        this.work.setSlotA(id, (op === UOP_POS || op === UOP_NEG || op === UOP_BIT_NOT) && !isNumberType(this.typeTable, type) && !(bigint && op !== UOP_POS)
          ? this.lang("toNumber", this.typeTable.internNumber(), [operand]) : operand);
        result = id;
        break;
      }
      case TK_ASSIGN:
        this.work.setSlotB(id, this.visitExpr(asExprId(this.work.slotB(id))));
        this.fitLanding(id);
        result = id;
        break;
      case HK_PROP_SET: result = this.lowerPropSet(id); break;
      case HK_ELEM_SET: result = this.lowerElemSet(id); break;
      case TK_FUNC_DECL:
      case TK_FN_EXPR:
      case TK_ARROW_FN: result = this.visitFunction(id); break;
      case HK_STR_JOIN: {
        if (this.work.flagsOf(id) !== FLAG_JOIN_EVAL_PAIR) {
          mapChildrenInPlace(this.work, id, child => this.visitNode(child));
          result = id;
          break;
        }
        const setup: NodeId[] = [];
        const parts: ExprId[] = [];
        for (let i = 0; i < 2; i++) {
          const part = readSliceAt(this.work, id, i);
          const raw = this.work.is(part, HK_CONVERT) && this.work.slotB(part) === CONV_COERCE_DEFAULT ? this.work.slotA(part) : part;
          const value = this.visitExpr(asExprId(raw));
          const temp = this.work.allocTemp("t5_join", this.tempSeq++, inferExprType(this.work, value));
          setup.push(this.ed.letStmt(temp.bind, value, VAR_CONST));
          parts.push(this.coerceExpr(this.typeTable.internString(), this.readTemp(temp), true));
        }
        result = this.wrapWithSetup(this.work.typeOf(id), setup, this.ed.strJoin(this.work.typeOf(id), parts));
        break;
      }
      case HK_CONVERT:
        mapChildrenInPlace(this.work, id, (child) => this.visitNode(child));
        this.fitLanding(id);
        result = this.work.slotB(id) === CONV_COERCE || this.work.slotB(id) === CONV_COERCE_DEFAULT
          ? this.coerceExpr(this.work.typeOf(id), asExprId(this.work.slotA(id)), this.work.slotB(id) === CONV_COERCE_DEFAULT) : id;
        break;
      case HK_LET: {
        mapChildrenInPlace(this.work, id, child => this.visitNode(child));
        this.fitLanding(id);
        const expr = asExprId(this.work.slotA(id));
        const effects = !this.usedBindings.has(this.work.slotB(id)) ? this.droppedCallEffects(expr) : undefined;
        result = effects === undefined ? id : this.ed.block(effects.map(arg => this.ed.exprStmt(arg)));
        break;
      }
      case HK_RETURN:
        mapChildrenInPlace(this.work, id, (child) => this.visitNode(child));
        this.fitLanding(id);
        result = id;
        break;
      case HK_PROP: result = this.lowerPropRead(id); break;
      case HK_ELEM: result = this.lowerElemRead(id); break;
      case TK_SPREAD: result = this.lowerOrphanSpread(id); break;
      case TK_OBJ_SPREAD: result = this.lowerOrphanObjSpread(id); break;
      default:
        mapChildrenInPlace(this.work, id, (child) => this.visitNode(child));
        result = id;
        break;
    }

    const refs = this.pendingDeclBodies.get(id);
    if (refs !== undefined) {
      if (result !== id) for (const ref of refs) this.work.setDeclBody(ref, result);
      this.pendingDeclBodies.delete(id);
    }
    return result;
  }

  private droppedCallEffects(expr: ExprId): ExprId[] | undefined {
    const k = this.work.kindOf(expr);
    if (k !== HK_CALL_DIRECT && k !== HK_NEW_DIRECT && k !== HK_CALL_CLOSURE && k !== HK_CALL_METHOD && k !== TK_NEW) return undefined;
    const decl = k === HK_CALL_DIRECT ? this.program.decls.resolveAndGet(this.work.resolveDefKey(asDefRef(this.work.slotA(expr)))) : undefined;
    if (!trustedInvocation(this.work.flagsOf(expr), decl?.flags)) return undefined;
    const effects = copyCallArgs(this.work, expr);
    if (k === HK_CALL_CLOSURE || k === HK_CALL_METHOD || k === TK_NEW) effects.unshift(asExprId(this.work.slotA(expr)));
    return effects;
  }

  /**
   * `M` of `import * as M` used as a value (`Object.keys(M)`, `"k" in M`, passed to a structurally typed parameter): the module namespace object. The receiver of `M.x` / `M.f(...)` / `new M.C()`
   * does not come here (each resolves by export, no object is materialized); other identifiers are unchanged.
   */
  protected lowerNamespaceIdent(id: NodeId): NodeId {
    const work = this.work;
    const bIdx = work.slotA(id);
    if (bIdx <= 0 || bIdx > work.bindCount) return id;
    const bindId = asBindingId(bIdx);
    if ((work.getBind(bindId).kindAndFlags & 0xff) !== BIND_IMPORT) return id;
    const ref = this.localDeclRefByBind.get(bindId);
    if (ref === undefined || !isImportDefRef(ref)) return id;
    const imp = work.getImport(defRefIndex(ref));
    if (imp.kind !== IMP_NAMESPACE) {
      const type = this.functionValueType(ref, work.typeOf(id));
      if (type !== work.typeOf(id)) work.setType(id, type);
      return id;
    }
    const out = withNodeOrigin(work, id, (): ExprId => this.buildNamespaceObject(imp.moduleKey, work.typeOf(id)));
    work.freeNode(id);
    return out;
  }

  protected visitClassLike(id: NodeId): NodeId {
    const work = this.work;
    const classRef = asDefRef(work.slotA(id));
    const classDef =
      classRef !== NO_DEF ? this.program.decls.canonicalDefKey(work.resolveDefKey(classRef)) : makeDefKey(work.moduleKey, "$AnonClass");

    if (classRef !== NO_DEF) this.classNodes.set(classRef, id);
    const frame = { classDef, classRef, isStaticContext: false, staticMember: false };
    this.classStack.push(frame);
    try {
      const len = readHeadSliceLen(work, id);
      const nextSlice: NodeId[] = [];
      for (let i = 0; i < len; i++) {
        // Members (class slice of lithEmitTir: after the superclass, instance field initializers HK_OBJ_PROP, constructor and methods TK_FN_EXPR, accessor pairs HK_OBJ_ACCESSOR)
        const child = readHeadSliceAt(work, id, i);
        frame.staticMember = i > 0 && this.isStaticClassMember(child);
        const visited = child !== NO_NODE ? this.visitNode(child) : NO_NODE;
        // Instance field initializers are typed by the field type.
        if (i > 0 && visited !== NO_NODE && work.kindOf(visited) === HK_OBJ_PROP) this.fitContext(work.slotA(visited) as NodeId, work.typeOf(visited));
        nextSlice.push(visited);
        frame.staticMember = false;
      }
      work.replaceSliceNodes(id, nextSlice);
      return id;
    } finally {
      this.classStack.pop();
    }
  }

  /**
   * A member of a class node (slice item after the superclass) that runs in the static context: a static method (its
   * declaration's flag), a static accessor pair or field initializer (the node's flag), or a `static {}` block (HK_BLOCK)
   * — `super.m()` there finds the ancestors' static members.
   */
  protected isStaticClassMember(child: NodeId): boolean {
    const work = this.work;
    if (child === NO_NODE) return false;
    const k = work.kindOf(child);
    if (k === TK_FN_EXPR) {
      const ref = asDefRef(work.slotA(child));
      return ref !== NO_DEF && isLocalDefRef(ref) && (work.getDecl(defRefIndex(ref)).flags & DECL_FLAG_STATIC) !== 0;
    }
    if (k === HK_BLOCK) return true;
    return (k === HK_OBJ_ACCESSOR || k === HK_OBJ_PROP) && (work.flagsOf(child) & DECL_FLAG_STATIC) !== 0;
  }

  /** Calls a function value already read: `before` and the argument setup statements run after it (JS reads the callee first, then evaluates arguments). */
  private callValue(
    callId: NodeId, fn: ExprId, sigTy: LocalTypeId, rawArgs: readonly ExprId[], targs: readonly LocalTypeId[], resTy: LocalTypeId,
    before: readonly StmtId[] = [],
  ): ExprId {
    const setup: StmtId[] = [];
    const plan = this.lowerCallArguments(callId, rawArgs, sigTy, REST_FLAT);
    const callee = this.holdBeforeArgSetup("callFn", fn, [...before, ...plan.setupStmts], setup);
    return this.wrapWithSetup(resTy, setup, this.closureCall(resTy, callee, plan.args, targs, plan.spreadTail));
  }

  /**
   * A call of the function value that `member` (a node with its object in slot A, the callee or what it converts) reads: the
   * object is evaluated once, then the key and the value, then the arguments, and the function gets the object as `this`.
   */
  private callMemberValue(
    callId: NodeId, member: NodeId, rawArgs: readonly ExprId[], targs: readonly LocalTypeId[],
  ): ExprId {
    const work = this.work, resTy = work.typeOf(callId), rawCallee = asExprId(work.slotA(callId));
    const sigTy = inferExprType(work, rawCallee), object = asNodeId(work.slotA(member));
    const out = withNodeOrigin(work, callId, (): ExprId => {
      const setup: StmtId[] = [];
      const objTy = object === NO_NODE ? NO_TYPE : inferExprType(work, asExprId(object));
      const self = this.ensureReceiverExpr(object, this.currentEnclosingClassDef());
      const recv = this.snapshot(self, setup, objTy === NO_TYPE ? inferExprType(work, self) : objTy);
      work.setSlotA(member, this.readTemp(recv));
      const fn = this.snapshot(this.visitExpr(rawCallee), setup, sigTy);
      const plan = this.lowerCallArguments(callId, rawArgs, sigTy, REST_FLAT);
      pushAll(setup, plan.setupStmts);
      return this.wrapWithSetup(resTy, setup, this.closureCall(resTy, this.readTemp(fn), [this.readTemp(recv), ...plan.args], targs, plan.spreadTail, FLAG_CALL_THIS));
    });
    work.freeNode(callId);
    return out;
  }

  protected resolveConstructorSigTypeId(classDef: DefKey): LocalTypeId {
    const cls = this.program.classes.getClass(classDef);
    if (cls?.ctorDeclId !== undefined) {
      const ctorDecl = this.program.decls.getDecl(cls.ctorDeclId);
      if (ctorDecl !== undefined) return this.ensureLocalTypeForDecl(ctorDecl);
    }
    const { moduleKey, declPath } = splitDefKey(this.program.decls.canonicalDefKey(classDef));
    const ctorCand = this.program.decls.resolveAndGet(makeDefKey(moduleKey, `${declPath}.constructor`));
    if (ctorCand !== undefined) return this.ensureLocalTypeForDecl(ctorCand);
    if (cls !== undefined && cls.superDef === undefined) {
      return this.typeTable.internFunc([{ params: [], returnType: this.typeTable.internClass(cls.defKey, []) }]);
    }
    if (cls?.superDef !== undefined) return this.resolveConstructorSigTypeId(cls.superDef);
    return NO_TYPE;
  }

  protected classifyElemToParamConvert(elemReadTy: LocalTypeId, paramTy: LocalTypeId): ConvKind {
    if (elemReadTy === NO_TYPE || paramTy === NO_TYPE) return CONV_CHECK;
    return isSubtypeOf(this.typeCtx, elemReadTy, paramTy) ? CONV_WIDEN : CONV_CHECK;
  }

  /**
   * The number of parameters of the callee when no argument past it can be observed. Flat arguments go to a callee that is found at run time (a closure, a method that a
   * subclass overrides) or to a library function, whose implementation can have more parameters than the signature of the call site.
   */
  private knownParamCount(sig: LocalTypeId, rest: RestMode): number | undefined {
    if (rest === REST_FLAT) return undefined;
    const plan = extractExpandedSigPlan(this.typeTable, sig);
    return plan === undefined || plan.hasRest ? undefined : plan.fixedParamTypes.length;
  }

  protected lowerCallArguments(
    callSiteId: NodeId,
    rawArgs: readonly ExprId[],
    calleeSigTypeId: LocalTypeId,
    rest: RestMode = REST_PACK, // argument packing for rest parameters (t5-rest.ts)
  ): { readonly setupStmts: readonly StmtId[]; readonly args: readonly ExprId[]; readonly spreadTail?: boolean } {
    const work = this.work;
    const pack = rest === REST_PACK_ALWAYS || (rest === REST_PACK && !isLibAmbientCallSite(work, this.typeTable, callSiteId, this.opts?.libModules));
    const packed = (args: readonly ExprId[]): readonly ExprId[] => {
      if (rest === REST_FLAT) {
        // Flat arguments are typed only by the fixed parameters before the rest parameter (later ones are elements of the rest array).
        const at = restParamOf(this.typeTable, calleeSigTypeId)?.index ?? args.length;
        fitArgsToSignature(work, this.typeTable, args.slice(0, at), calleeSigTypeId);
        return args;
      }
      const out = pack ? withNodeOrigin(work, callSiteId, () => packRestArgs(this.ed, this.typeTable, args, calleeSigTypeId)) : args;
      if (rest !== REST_KEEP) fitArgsToSignature(work, this.typeTable, out, calleeSigTypeId); // fresh array literals are typed by parameter types (t5-ctxtype.ts)
      return out;
    };
    if (!rawArgs.some((a) => work.kindOf(a) === TK_SPREAD)) {
      const plain = rawArgs.map(arg => this.visitExpr(arg));
      return { setupStmts: [], args: packed(plain) };
    }

    const { pieces, hasDynSpread } = this.classifySpreadPieces(rawArgs, this.knownParamCount(calleeSigTypeId, rest));
    if (!hasDynSpread) {
      return withNodeOrigin(work, callSiteId, () => {
        const { setupStmts, flatExprs } = this.flattenStaticSpreadPieces(pieces);
        return { setupStmts, args: packed(flatExprs) };
      });
    }

    return withNodeOrigin(work, callSiteId, () => {
      const unknownTy = this.typeTable.internUnknown();
      const elemReadTy = this.typeTable.internUnion([unknownTy, this.typeTable.internUndefined()]);
      const arrTy = this.typeTable.internArray(unknownTy, false);
      const numTy = this.typeTable.internNumber();

      const combinedArrExpr = this.materializeSpread(pieces, arrTy);
      // Indirect call: the whole spread result is the last argument and the backend flattens it into argv (FLAG_CALL_SPREAD).
      if (rest === REST_FLAT) return { setupStmts: [], args: [combinedArrExpr], spreadTail: true };
      const tmpArr = this.work.allocTemp("t5_tmpArr", this.tempSeq++, arrTy);
      const setupStmts: StmtId[] = [this.ed.letStmt(tmpArr.bind, combinedArrExpr, VAR_CONST)];

      const rawPlan = extractExpandedSigPlan(this.typeTable, calleeSigTypeId);
      const fixedParamTypes = rawPlan !== undefined ? rawPlan.fixedParamTypes : [];
      const hasRest = rawPlan !== undefined ? rawPlan.hasRest : true;
      const restArrayType = rawPlan !== undefined && rawPlan.hasRest ? rawPlan.restArrayType : arrTy;
      const fixedCount = fixedParamTypes.length;

      const outArgs: ExprId[] = [];
      for (let i = 0; i < fixedCount; i++) {
        const paramTy = fixedParamTypes[i]!;
        const targetTy = paramTy !== NO_TYPE ? paramTy : unknownTy;
        const elemExpr = this.ed.elem(elemReadTy, this.readTemp(tmpArr), this.ed.litNum(numTy, i));
        outArgs.push(this.ed.convert(targetTy, this.classifyElemToParamConvert(elemReadTy, targetTy), elemExpr));
      }
      if (hasRest) {
        outArgs.push(langSlice(this.lang, this.ed, this.typeTable, restArrayType, this.readTemp(tmpArr), fixedCount));
      }
      return { setupStmts, args: outArgs };
    });
  }

  /**
   * Indirect call HK_CALL_CLOSURE: `args` are flat arguments (lowerCallArguments with REST_FLAT); with `spreadTail` the last argument is an array
   * to flatten into argv (FLAG_CALL_SPREAD). `flags` are extra call flags (FLAG_CALL_THIS).
   */
  closureCall(resTy: LocalTypeId, fn: ExprId, args: readonly ExprId[], targs: readonly LocalTypeId[], spreadTail: boolean | undefined, flags = 0): ExprId {
    const call = this.ed.callClosure(resTy, fn, args, targs);
    const all = flags | (spreadTail === true ? FLAG_CALL_SPREAD : 0);
    if (all !== 0) this.work.setFlags(call, all);
    return call;
  }

  // ---- 3.5b Packing signature of direct calls and lib → std binding (t5-stdbind.ts) ----

  /** Declared type of a direct call target (DefRef of a function / method / constructor): from this segment's declaration, a ProgramIndex declaration or the import record */
  protected declTypeOfTarget(target: DefRef): LocalTypeId {
    if (target === NO_DEF) return NO_TYPE;
    if (isLocalDefRef(target)) return this.work.getDecl(defRefIndex(target)).typeId;
    const decl = this.program.decls.resolveAndGet(this.program.decls.canonicalDefKey(this.work.resolveDefKey(target)));
    return decl !== undefined ? this.ensureLocalTypeForDecl(decl) : this.work.getImport(defRefIndex(target)).localTypeId;
  }

  /**
   * Signature used to pack rest arguments of a direct call: the implementation signature of the callee declaration (implTy) decides where to pack, not the overload selected at the call site
   * (`function f(s: string); function f(...xs: unknown[])` also packs `f("hi")` into `["hi"]`). When both have the rest parameter at the same position, the call site's signature is used
   * (type arguments substituted, array literal type as at the call site); without an implementation signature the call site's is used. Spread is split by parameter count, so with a spread argument
   * the call site signature's fixed and optional parameter counts must also match the implementation (an overload may declare fewer).
   */
  protected packSigOf(implTy: LocalTypeId, siteSig: LocalTypeId, rawArgs: readonly ExprId[]): LocalTypeId {
    if (implTy === NO_TYPE) return siteSig;
    if (siteSig === NO_TYPE || !sameRestParam(this.typeTable, siteSig, implTy)) return implTy;
    if (!rawArgs.some((a) => this.work.kindOf(a) === TK_SPREAD)) return siteSig;
    const site = extractExpandedSigPlan(this.typeTable, siteSig), impl = extractExpandedSigPlan(this.typeTable, implTy);
    return site !== undefined && site.fixedParamTypes.length === impl?.fixedParamTypes.length && site.optionalCount === impl.optionalCount ? siteSig : implTy;
  }

  /**
   * Call bound to a std implementation: arguments are first lowered flat (the call site signature only types the fixed arguments), then packed once by the implementation signature (StdBinder.packFlat);
   * the alias root of the discarded lib path expression `dropped` (maybe in the temporal dead zone) stays as a leading item of HK_SEQ, evaluated before the arguments.
   */
  protected stdDirect(
    callId: NodeId, dropped: NodeId, rawArgs: readonly ExprId[], siteSig: LocalTypeId, resTy: LocalTypeId,
    implType: LocalTypeId, mk: (args: readonly ExprId[]) => ExprId,
  ): ExprId {
    const std = this.std!;
    return withNodeOrigin(this.work, callId, (): ExprId => {
      const root = std.aliasRoot(dropped);
      const keep = root !== undefined ? this.visitExpr(asExprId(root)) : undefined;
      const plan = this.lowerCallArguments(callId, rawArgs, siteSig, REST_FLAT);
      const call = this.wrapWithSetup(resTy, plan.setupStmts, std.packFlat(resTy, plan.args, plan.spreadTail === true, implType, mk));
      return keep !== undefined ? this.ed.seq(resTy, keep, call) : call;
    });
  }

  /** `P.m(args)` (the receiver's lib path is P): with a std implementation HK_CALL_DIRECT(impl, args), receiver dropped (alias root kept) */
  protected tryStdStaticCall(
    callId: NodeId, rawCallee: ExprId, rawRecv: ExprId, propName: string, rawArgs: readonly ExprId[], siteSig: LocalTypeId, resTy: LocalTypeId,
  ): ExprId | undefined {
    const p = this.std?.pathOf(rawRecv);
    const impl = p !== undefined ? this.std!.staticCall(p, propName) : undefined;
    if (impl === undefined) return undefined;
    const key = rawArgs[1];
    const literal = key === undefined ? undefined : this.work.kindOf(key) === HK_LIT_STR ? readLitStr(this.work, this.work.at(key, HK_LIT_STR))
      : this.work.kindOf(key) === HK_LIT_NUM ? String(readLitNum(this.work, this.work.at(key, HK_LIT_NUM))) : undefined;
    const namedGet = p === "Reflect" && propName === "get" && rawArgs.length === 2 && literal !== undefined;
    const namedSet = p === "Reflect" && propName === "set" && rawArgs.length === 3 && literal !== undefined && !isReservedKey(literal)
      && this.std?.ownerParts(inferExprType(this.work, rawArgs[0]!))?.has(OBJECT_PART) !== false ? literal : undefined;
    const out = this.stdDirect(callId, rawRecv, rawArgs, siteSig, resTy, impl.type, (args) => {
      const bool = this.typeTable.internBoolean();
      // The class value of an instance is found by the compiled read of the name, not by a member row.
      if (namedGet && literal === "constructor") {
        const setup: StmtId[] = [];
        const target = this.snapshot(args[0]!, setup, this.typeTable.internUnknown(), "reflectTarget");
        const method = this.ed.litStr(this.typeTable.internString(), "get");
        setup.push(this.ed.exprStmt(this.lang(LANG_REFLECT_REQUIRE_OBJECT, this.typeTable.internVoid(), [this.readTemp(target), method])));
        const value = this.ed.prop(this.typeTable.internUnknown(), this.readTemp(target), this.work.internStr("constructor"));
        return this.ed.blockExpr(resTy, setup, this.ed.convert(resTy, CONV_CHECK, value));
      }
      // the key operand is judged by reachability through the std implementation's body (fe/assemble/open-keys.ts)
      if (namedGet) return this.ed.callDirect(resTy, impl.ref, [...args, this.ed.litBool(bool, true)]);
      // A lib overload chosen by a literal argument (`crypto.subtle.digest("SHA-256", …)`) dispatches to the sigHash sub-entry of the
      // std implementation, like a public platform module's overload; any other resolved signature keeps the merged entry.
      if (namedSet === undefined) return this.literalOverload(siteSig) ? this.directCall(resTy, impl.ref, args, [], siteSig, impl.type, impl.type)
        : this.ed.callDirect(resTy, impl.ref, args);
      // literal key on a class instance: the typed member write (the fallback is the std Reflect$set; plain objects always take it)
      const recv = this.work.allocTemp("t5_reflectTarget", this.tempSeq++, this.typeTable.internUnknown());
      const value = this.work.allocTemp("t5_reflectValue", this.tempSeq++, this.typeTable.internUnknown());
      const name = () => this.ed.litStr(this.typeTable.internString(), namedSet);
      const has = this.lang(LANG_REFLECT_HAS_MEMBER, bool, [this.readTemp(recv), name()]);
      const write = this.ed.propSet(this.typeTable.internUnknown(), this.readTemp(recv), this.work.internStr(namedSet), this.readTemp(value));
      const fallback = this.ed.callDirect(resTy, impl.ref, [this.readTemp(recv), name(), this.readTemp(value)]);
      return this.ed.blockExpr(resTy, [this.ed.letStmt(recv.bind, args[0]!, VAR_CONST), this.ed.letStmt(value.bind, args[2]!, VAR_CONST)],
        this.ed.cond(resTy, has, this.ed.seq(bool, write, this.ed.litBool(bool, true)), fallback));
    });
    this.work.freeNode(rawCallee);
    this.work.freeNode(callId);
    return out;
  }

  /** `P(args)` (the callee's lib path is P): with a `P call` std implementation HK_CALL_DIRECT(impl, args); does not release callId */
  protected tryStdCallValue(callId: NodeId, rawCallee: ExprId, rawArgs: readonly ExprId[], siteSig: LocalTypeId, resTy: LocalTypeId): ExprId | undefined {
    const p = this.std?.pathOf(rawCallee);
    const impl = p !== undefined ? this.std!.callImpl(p) : undefined;
    if (impl === undefined) return undefined;
    // String's rest array would first box a u32 as a rounded Val32 number.
    // Keep alias evaluation (including TDZ checks) ahead of the argument.
    if (p === "String" && rawArgs.length === 1 && this.work.kindOf(rawArgs[0]!) !== TK_SPREAD) {
      const arg = rawArgs[0]!;
      const ty = this.typeTable.getType(inferExprType(this.work, arg));
      if (ty?.tag === TY_MACHINE && ty.machine === MACH_U32) return withNodeOrigin(this.work, callId, () => {
        const root = this.std!.aliasRoot(rawCallee);
        const keep = root === undefined ? undefined : this.visitExpr(asExprId(root));
        const value = this.coerceExpr(resTy, this.visitExpr(arg));
        return keep === undefined ? value : this.ed.seq(resTy, keep, value);
      });
    }
    return this.stdDirect(callId, rawCallee, rawArgs, siteSig, resTy, impl.type, (a) => this.ed.callDirect(resTy, impl.ref, a));
  }

  /** Direct call of a function declared in lib that std implements: call the implementation (packed by its signature); does not release callId */
  protected stdLibFuncCall(
    callId: NodeId, rawCallee: ExprId, impl: StdImpl, rawArgs: readonly ExprId[], siteSig: LocalTypeId, targs: readonly LocalTypeId[], resTy: LocalTypeId,
  ): ExprId {
    // A non-generic implementation consumes no type arguments, and a single one on a call of it is the resolved signature of a sigHash
    // sub-entry (fe/assemble/reachability.ts): the source's own type arguments stay with generic implementations only.
    const fn = this.typeTable.getType(impl.type);
    const generic = fn?.tag !== TY_FUNC || fn.signatures.some(s => s.typeParams.length > 0);
    return this.stdDirect(callId, rawCallee, rawArgs, siteSig, resTy, impl.type, (a) => this.ed.callDirect(resTy, impl.ref, a, generic ? targs : []));
  }

  /**
   * Instance method call (flat arguments): when the program has std and the receiver type's only owner O has an implementation of `O.prototype.m`, a direct call to it (receiver as
   * first argument, packed by the implementation signature, t5-stdbind.ts); several owners each with one dispatch by type test; otherwise HK_CALL_METHOD (dynamic spread sets
   * FLAG_CALL_SPREAD and the dispatch adapter entry packs by the implementation hit).
   */
  protected methodCall(
    resTy: LocalTypeId, recv: ExprId, name: number, args: readonly ExprId[], spreadTail: boolean, targs: readonly LocalTypeId[], parts: Map<string, LocalTypeId[]> | undefined,
  ): ExprId {
    const std = this.std;
    const nameStr = this.work.strings.get(asStrId(name));
    if (std !== undefined && parts !== undefined) {
      if (parts.size > 1) {
        // Object type that admits primitives: the object part stays HK_CALL_METHOD.
        const d = std.dispatchUnion(resTy, recv, args, nameStr, parts, (r, a) => {
          const call = this.ed.callMethod(resTy, r, name, a, targs);
          if (spreadTail) this.work.setFlags(call, FLAG_CALL_SPREAD);
          return call;
        }, spreadTail);
        if (d !== undefined) {
          return d;
        }
      } else {
        const [owner] = parts.keys();
        const impl = std.ownerMethod(owner!, nameStr);
        if (impl !== undefined) {
          // The one-value Array.fill overload needs no relative-index
          // normalization. Evaluate the receiver once and read length only
          // after the argument (it may have resized the original array).
          if (owner === "Array" && nameStr === "fill" && !spreadTail && args.length === 1) {
            const array = this.work.allocTemp("t5_array", this.tempSeq++, inferExprType(this.work, recv));
            const num = this.typeTable.internNumber();
            const end = this.ed.intrinsic(num, INTR_ARRAY_LEN, [this.readTemp(array)]);
            const fill = this.ed.intrinsic(this.typeTable.internVoid(), INTR_ARRAY_FILL,
              [this.readTemp(array), args[0]!, this.ed.litNum(num, 0), end]);
            return this.ed.blockExpr(resTy, [this.ed.letStmt(array.bind, recv, VAR_CONST),
              this.ed.exprStmt(fill)], this.readTemp(array));
          }
          return std.packFlat(resTy, [recv, ...args], spreadTail, impl.type, (a) => this.ed.callDirect(resTy, impl.ref, a));
        }
      }
    }
    const call = this.ed.callMethod(resTy, recv, name, args, targs);
    if (spreadTail) this.work.setFlags(call, FLAG_CALL_SPREAD);
    return call;
  }

  /** `new P(args)` (the callee's lib path is P): std implementation of `P new` → HK_CALL_DIRECT; P is a std class → HK_NEW_DIRECT(it) */
  protected tryStdNew(newId: NodeId, rawCallee: ExprId, rawArgs: readonly ExprId[], targs: readonly LocalTypeId[], resTy: LocalTypeId): ExprId | undefined {
    const p = this.std?.pathOf(rawCallee);
    const n = p !== undefined ? this.std!.newImpl(p) : undefined;
    if (n === undefined) return undefined;
    const siteSig = inferExprType(this.work, rawCallee);
    const out = n.kind === "function"
      ? this.stdDirect(newId, rawCallee, rawArgs, siteSig, resTy, n.impl.type, (a) => this.literalOverload(siteSig)
        ? this.directCall(resTy, n.impl.ref, a, [], siteSig, n.impl.type, n.impl.type)
        : this.ed.callDirect(resTy, n.impl.ref, a))
      : this.stdDirect(newId, rawCallee, rawArgs, siteSig, resTy, n.ctorType, (a) => this.ed.newDirect(resTy, n.impl.ref, a, targs));
    this.work.freeNode(newId);
    return out;
  }

  /** Member read `r.m` bound to a std implementation (constant, static method as a value, accessor); does not release id */
  protected tryStdPropRead(id: NodeId, rawObj: ExprId, propName: string, propStr: StrId, resTy: LocalTypeId): ExprId | undefined {
    const std = this.std;
    if (std === undefined) return undefined;
    // `Temporal.Instant` / `Intl.NumberFormat` (the lib path is a std class, the namespace is type only): read the class itself; t6 lowers it like a class of this segment
    // (right of instanceof → HK_INSTANCEOF, value position → @new factory closure); the alias root is still evaluated.
    const selfPath = std.pathOf(id);
    const cls = selfPath !== undefined ? std.newImpl(selfPath) : undefined;
    if (cls?.kind === "class") {
      return withNodeOrigin(this.work, id, (): ExprId => {
        const root = std.aliasRoot(id);
        const keep = root !== undefined ? this.visitExpr(asExprId(root)) : undefined;
        const e = this.ed.globalGet(resTy, cls.impl.ref);
        return keep !== undefined ? this.ed.seq(resTy, keep, e) : e;
      });
    }
    const recvTy = inferExprType(this.work, rawObj);
    let cachedParts: Map<string, LocalTypeId[]> | undefined, partsLoaded = false;
    const getParts = (): Map<string, LocalTypeId[]> | undefined => (partsLoaded ? cachedParts : (partsLoaded = true, cachedParts = std.ownerParts(recvTy)));
    const r = std.propRead(std.pathOf(rawObj), recvTy, propName, resTy, getParts);
    if (r === undefined) {
      // Read on an object type that admits primitives (`x.length` where x: { readonly length: number } is a string): primitives read their own owner's accessor.
      const parts = getParts();
      if (parts === undefined || !parts.has(OBJECT_PART)) return undefined;
      return withNodeOrigin(this.work, id, (): ExprId | undefined =>
        std.dispatchPropRead(resTy, () => this.visitExpr(rawObj), propName, parts, (o) => this.ed.prop(resTy, o, propStr)));
    }
    return withNodeOrigin(this.work, id, (): ExprId => {
      const ref = r.impl.ref;
      // The function of a method is found by the property tables, which take any receiver; a primitive has no property access of its own.
      if (r.kind === "method") return this.ed.prop(resTy, this.ed.convert(this.typeTable.internUnknown(), CONV_WIDEN, this.visitExpr(rawObj)), propStr);
      if (r.kind === "getter") return this.ed.callDirect(resTy, ref, [this.visitExpr(rawObj)]);
      // Receiver dropped: the alias root of the lib path is still evaluated; for instance constants (bound by owner) a receiver that is not a lib path is still evaluated.
      const root = std.aliasRoot(rawObj);
      const keep = root !== undefined
        ? this.visitExpr(asExprId(root))
        : r.withRecv && !isEffectFreeToDrop(this.work, rawObj) ? this.visitExpr(rawObj) : undefined;
      const e = r.kind === "global" ? this.ed.globalGet(resTy, ref) : r.kind === "closure" ? this.ed.closure(resTy, ref, []) : this.ed.callDirect(resTy, ref, []);
      return keep !== undefined ? this.ed.seq(resTy, keep, e) : e;
    });
  }

  protected wrapWithSetup(resTy: LocalTypeId, setupStmts: readonly StmtId[], expr: ExprId): ExprId {
    return setupStmts.length === 0 ? expr : this.ed.blockExpr(resTy, setupStmts, expr);
  }

  /**
   * `expr` (a callee or receiver, already lowered) is evaluated before the arguments. Lowering the arguments may produce
   * statements that run ahead of the call node (`argSetup`: spreads that are sliced or ordered); then a non-trivial `expr` is
   * held in a temp in front of them, or those statements would run first (ECMA-262 EvaluateCall). Pushes onto `setup`.
   */
  protected holdBeforeArgSetup(prefix: string, expr: ExprId, argSetup: readonly StmtId[], setup: StmtId[]): ExprId {
    const out = argSetup.length ? this.holdValue(expr, setup, prefix) : expr;
    pushAll(setup, argSetup);
    return out;
  }

  // ---- 3.6 Primitive application and the five-way typing of TK_CALL (Object.assign is in t5-containers.ts) ----

  protected applyIntrinsicSpecToCall(
    callId: NodeId,
    spec: IntrinsicBindSpec,
    rawArgs: readonly ExprId[],
    targs: readonly LocalTypeId[],
    calleeSigTy: LocalTypeId,
    resTy: LocalTypeId,
  ): ExprId | undefined {
    const work = this.work;
    switch (spec.action) {
      case "object-assign":
        return this.lowerObjectAssignCall(callId, rawArgs, resTy);
      case "reflect-apply":
        return rawArgs.length < 2 ? undefined : this.tryInvocation(callId, rawArgs[0]!, "apply", rawArgs.slice(1), resTy);
      case "regex-ctor": {
        if (rawArgs.some((a) => work.kindOf(a) !== HK_LIT_STR)) {
          // `RegExp(x)` is no construction: std has a function for the call.
          const called = work.kindOf(callId) === TK_CALL ? this.tryStdCallValue(callId, asExprId(work.slotA(callId)), rawArgs, calleeSigTy, resTy) : undefined;
          if (called !== undefined) return called;
          // `new RegExp(...pair)`: cut the spread into pattern and flags like any call's
          const strTy = this.typeTable.internUnion([this.typeTable.internUnknown(), this.typeTable.internUndefined()]);
          const param = (name: string) => ({ name, type: strTy, optional: true, rest: false });
          const plan = this.lowerCallArguments(callId, rawArgs, this.typeTable.internFunc([{ params: [param("pattern"), param("flags")], returnType: resTy }]));
          return this.wrapWithSetup(resTy, [...plan.setupStmts], this.lang(LANG_REGEX_FROM_PATTERN, resTy,
            [0, 1].map((i) => plan.args[i] ?? this.ed.litUndef(this.typeTable.internUndefined()))));
        }
        const text = (i: number): string => {
          if (i >= rawArgs.length) return "";
          const a = rawArgs[i]!;
          const v = readLitStr(work, work.at(a, HK_LIT_STR));
          work.freeNode(a);
          return v;
        };
        const pattern = text(0);
        return this.constRegExp(callId, pattern, text(1), resTy);
      }
      case "intrinsic":
        // Primitive argument counts are fixed: a dynamic spread (`xs.push(...ys)`) does not use the primitive; it lowers as an ordinary call and t5-stdbind binds it to the std implementation
        // (which packs by its own rest parameter).
        if (this.hasDynamicSpread(rawArgs)) return undefined;
        return withNodeOrigin(work, callId, (): ExprId => {
          const plan = this.lowerCallArguments(callId, rawArgs, calleeSigTy, REST_KEEP);
          return this.wrapWithSetup(resTy, plan.setupStmts, this.ed.intrinsic(resTy, spec.intrinsicId, plan.args, targs));
        });
      case "typed-array-class":
        return undefined;
    }
  }

  protected resolveStaticReceiverDefRef(rawRecv: ExprId): DefRef | undefined {
    const work = this.work;
    const rk = work.kindOf(rawRecv);
    if (rk === TK_IDENT) {
      const bIdx = work.slotA(rawRecv);
      if (bIdx > 0 && bIdx <= work.bindCount) {
        const bindId = asBindingId(bIdx);
        const bk = work.getBind(bindId).kindAndFlags & 0xff;
        if (bk === BIND_IMPORT || bk === BIND_CLASS || bk === BIND_FUNC) return this.localDeclRefByBind.get(bindId);
      }
      return undefined;
    }
    if (rk === HK_GLOBAL_GET) {
      const ref = asDefRef(work.slotA(rawRecv));
      return ref !== NO_DEF ? ref : undefined;
    }
    if (rk === HK_THIS) {
      const top = this.classStack[this.classStack.length - 1];
      if (top !== undefined && top.isStaticContext && top.classRef !== NO_DEF) return top.classRef;
    }
    return undefined;
  }

  protected tryLookupMemberIntrinsicSpec(rawRecv: ExprId, propName: string): IntrinsicBindSpec | undefined {
    return resolveMemberIntrinsicInProgram(
      this.work, this.program, this.intrinsicLookup,
      this.resolveStaticReceiverDefRef(rawRecv), propName, rawRecv, (e) => this.resolveStaticReceiverDefRef(e),
    );
  }

  // ---- 3.6b Static desugaring of .call / .apply / .bind / Reflect.apply ----

  protected resolveDirectStaticFuncTarget(rawFn: ExprId): {
    readonly targetRef: DefRef; readonly sigTy: LocalTypeId; readonly intrSpec: IntrinsicBindSpec | undefined;
  } | undefined {
    return resolveDirectStaticFuncTargetInProgram(
      this.work, this.program, this.intrinsicLookup, this.localDeclRefByBind,
      (recv) => this.resolveStaticReceiverDefRef(recv),
      (decl) => this.ensureLocalTypeForDecl(decl),
      (decl) => this.ensureDefRefForDecl(decl),
      rawFn,
    );
  }

  protected isCallableTargetExpr(rawFn: ExprId): boolean {
    const fk = this.work.kindOf(rawFn);
    if (fk === TK_ARROW_FN || fk === TK_FN_EXPR || fk === TK_FUNC_DECL || this.resolveDirectStaticFuncTarget(rawFn) !== undefined) return true;
    return isCallableTypeInProgram(this.typeTable, this.program, this.work.moduleKey, this.importer, inferExprType(this.work, rawFn));
  }

  protected isCallableMemberTarget(rawMethodExpr: ExprId): boolean {
    if (this.isCallableTargetExpr(rawMethodExpr)) return true;
    const mTy = inferExprType(this.work, rawMethodExpr);
    return mTy === NO_TYPE || this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, mTy))?.tag === TY_UNKNOWN;
  }

  protected buildApplyRawArgs(callId: NodeId, argsArrayOrUndef: ExprId | undefined): ExprId[] {
    if (argsArrayOrUndef === undefined) return [];
    if (isStaticNullOrUndefInSeg(this.work, argsArrayOrUndef)) { this.work.freeNode(argsArrayOrUndef); return []; }
    return [withNodeOrigin(this.work, callId, () => this.tb.spread(inferExprType(this.work, argsArrayOrUndef), argsArrayOrUndef))];
  }

  protected lowerFreeThisCallOrApply(
    callId: NodeId, rawFn: ExprId, rawThisArgOrUndef: ExprId | undefined,
    fwdRawArgs: readonly ExprId[], targs: readonly LocalTypeId[], resTy: LocalTypeId,
  ): ExprId {
    const work = this.work;
    return withNodeOrigin(work, callId, (): ExprId => {
      let sideEffectStmt: StmtId | undefined;
      if (rawThisArgOrUndef !== undefined) {
        const se = extractVoidSideEffectExprInSeg(work, rawThisArgOrUndef);
        if (se !== undefined) sideEffectStmt = this.ed.exprStmt(this.visitExpr(se));
        work.freeNode(rawThisArgOrUndef);
      }
      const directStatic = this.resolveDirectStaticFuncTarget(rawFn);
      if (directStatic !== undefined) {
        if (directStatic.intrSpec !== undefined) {
          const applied = this.applyIntrinsicSpecToCall(callId, directStatic.intrSpec, fwdRawArgs, targs, directStatic.sigTy, resTy);
          if (applied !== undefined) {
            if (work.kindOf(rawFn) === HK_PROP) work.freeNode(readPropObject(work, work.at(rawFn, HK_PROP)));
            work.freeNode(rawFn);
            return sideEffectStmt !== undefined ? this.wrapWithSetup(resTy, [sideEffectStmt], applied) : applied;
          }
        }
        if (directStatic.targetRef !== NO_DEF) {
          const libImpl = this.std?.libFuncImpl(directStatic.targetRef);
          if (libImpl !== undefined) {
            const call = this.stdLibFuncCall(callId, rawFn, libImpl, fwdRawArgs, directStatic.sigTy, targs, resTy);
            return sideEffectStmt !== undefined ? this.wrapWithSetup(resTy, [sideEffectStmt], call) : call;
          }
          const packSig = this.packSigOf(this.declTypeOfTarget(directStatic.targetRef), directStatic.sigTy, fwdRawArgs);
          const plan = this.lowerCallArguments(callId, fwdRawArgs, packSig, REST_PACK_ALWAYS);
          if (work.kindOf(rawFn) === HK_PROP) work.freeNode(readPropObject(work, work.at(rawFn, HK_PROP)));
          work.freeNode(rawFn);
          const setup = sideEffectStmt !== undefined ? [sideEffectStmt, ...plan.setupStmts] : plan.setupStmts;
          return this.wrapWithSetup(resTy, setup, this.ed.callDirect(resTy, directStatic.targetRef, plan.args, targs));
        }
      }
      const stdCall = this.tryStdCallValue(callId, rawFn, fwdRawArgs, inferExprType(work, rawFn), resTy);
      if (stdCall !== undefined) return sideEffectStmt !== undefined ? this.wrapWithSetup(resTy, [sideEffectStmt], stdCall) : stdCall;
      const fnVal = this.visitExpr(rawFn);
      const fnSigTy = inferExprType(work, rawFn) !== NO_TYPE ? inferExprType(work, rawFn) : inferExprType(work, fnVal);
      // the function value is read before thisArg's effect and the arguments (`fn.call(void (fn = g), x)` calls the old fn)
      return this.callValue(callId, fnVal, fnSigTy, fwdRawArgs, targs, resTy, sideEffectStmt !== undefined ? [sideEffectStmt] : []);
    });
  }

  /**
   * The receiver argument can be treated as "no this" (ordinary call with this_val undefined): static undefined / void / null; but when the callee has `this: T`,
   * `null` is a real receiver (`this === null` is observable) and must be passed through lowerInvocation.
   */
  protected isFreeThisArg(rawFn: ExprId, rawThisArg: ExprId): boolean {
    const work = this.work;
    if (!isNullishOrVoidThisArgInSeg(work, rawThisArg)) return false;
    if (work.kindOf(skipWiden(work, rawThisArg)) !== HK_LIT_NULL) return true;
    // A literal `null` is a real receiver when the callee (or any member of a union of callees) declares `this: T`. The type of a function
    // value need not say so, thus only a function that is known by its name can be called without it.
    return !this.declaresThis(inferExprType(work, rawFn), 0) && this.resolveDirectStaticFuncTarget(rawFn) !== undefined;
  }

  /** the function type t, or a member of the union t, has a signature with thisType */
  protected declaresThis(t: LocalTypeId, depth: number): boolean {
    if (t === NO_TYPE || depth > 8) return false;
    const e = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, t));
    if (e?.tag === TY_FUNC) return e.signatures.some((s) => s.thisType !== NO_TYPE);
    if (e?.tag === TY_OBJECT) return e.callSignatures.some((s) => s.thisType !== NO_TYPE);
    if (e?.tag === TY_UNION) return e.members.some((m) => this.declaresThis(m, depth + 1));
    return false;
  }

  // The closure entry packs only the tail actually received at the call (keeping arguments.length). A fixed prefix takes
  // the fixed slots of emitFlatArgv directly; only a dynamic prefix needs the two variable parts joined.
  private bindArrow(
    callSiteId: NodeId, rawBoundArgs: readonly ExprId[], stmts: StmtId[], calleeSigTy: LocalTypeId, resTy: LocalTypeId,
    mkInner: (retTy: LocalTypeId, args: readonly ExprId[], spreadTail: boolean) => ExprId,
    flat: boolean, target: SynthLocal,
  ): ExprId {
    const work = this.work, table = this.typeTable;
    const unknownTy = table.internUnknown();
    const arrTy = table.internArray(unknownTy, false);
    const { pieces, hasDynSpread } = this.classifySpreadPieces(rawBoundArgs, undefined);
    const fixed: SynthLocal[] = [];
    let bound: SynthLocal | undefined;
    // The bound function's own `length` is per instance (std `__rt_boundFunction`): max(0, target.length - bound argument count).
    const finish = (ty: LocalTypeId, arrow: ExprId): ExprId => {
      const num = table.internNumber();
      const args = [arrow, this.tb.ident(target.typeId, target.bind), this.ed.litNum(num, fixed.length)];
      if (bound !== undefined) args.push(this.tb.ident(bound.typeId, bound.bind));
      return this.ed.blockExpr(ty, stmts, this.lang(LANG_BOUND_FUNCTION, ty, args));
    };
    if (hasDynSpread) {
      bound = this.snapshot(this.materializeSpread(pieces, arrTy), stmts, arrTy);
    } else {
      const { setupStmts, flatExprs } = this.flattenStaticSpreadPieces(pieces);
      pushAll(stmts, setupStmts);
      for (const value of flatExprs) fixed.push(this.snapshot(value, stmts));
    }
    if (flat) {
      const retTy = firstSigOf(table, resTy)?.returnType ?? firstSigOf(table, calleeSigTy)?.returnType ?? unknownTy;
      const fnTy = table.internFunc([{ params: [{ name: "args", type: arrTy, optional: false, rest: true }], returnType: retTy }]);
      const b = work.addBind(`$t5_bp${this.tempSeq++}`, arrTy, BIND_PARAM);
      const tail = this.tb.ident(arrTy, b);
      const args = fixed.map(t => this.tb.ident(t.typeId, t.bind));
      args.push(bound === undefined ? tail : langConcat(this.lang, this.ed, table, arrTy, [this.tb.ident(arrTy, bound.bind), tail]));
      const arrow = this.tb.arrowFn(fnTy, asDefRef(0), mkInner(retTy, args, true), [this.tb.ident(arrTy, b)]);
      return finish(resTy !== NO_TYPE ? resTy : fnTy, arrow);
    }
    if (bound === undefined) {
      const { boundFnTy, retTy, paramIdents, innerCallArgs } = this.planBind(fixed, calleeSigTy, resTy);
      return finish(boundFnTy, this.tb.arrowFn(boundFnTy, asDefRef(0), mkInner(retTy, innerCallArgs, false), paramIdents));
    }
    const boundFnTy = firstSigOf(table, resTy) !== undefined
      ? resTy
      : table.internFunc([{ params: [{ name: "args", type: arrTy, optional: false, rest: true }], returnType: firstSigOf(table, calleeSigTy)?.returnType ?? unknownTy }]);
    const own = firstSigOf(table, boundFnTy)!;
    const retTy = own.returnType !== NO_TYPE ? own.returnType : unknownTy;
    const paramIdents: ExprId[] = [];
    const innerRaw: ExprId[] = [this.tb.spread(arrTy, this.tb.ident(arrTy, bound.bind))];
    for (const p of own.params) {
      const b = work.addBind(`$t5_bp${this.tempSeq++}`, p.type, BIND_PARAM);
      paramIdents.push(this.tb.ident(p.type, b));
      innerRaw.push(p.rest ? this.tb.spread(p.type, this.tb.ident(p.type, b)) : this.tb.ident(p.type, b));
    }
    const plan = this.lowerCallArguments(callSiteId, innerRaw, calleeSigTy);
    const body = this.wrapWithSetup(retTy, plan.setupStmts, mkInner(retTy, plan.args, false));
    return finish(boundFnTy, this.tb.arrowFn(boundFnTy, asDefRef(0), body, paramIdents));
  }

  /** Arrow function of `.bind`: type and parameter list agree, inner arguments are cut by the bound function's signature (t5-calls-bind.ts) */
  protected planBind(boundTmps: readonly SynthLocal[], calleeSigTy: LocalTypeId, resTy: LocalTypeId): BoundArrowPlan {
    return planBoundArrow(
      this.work, this.ed, this.tb, this.typeTable, this.lang, () => this.tempSeq++, boundTmps, calleeSigTy, resTy,
      (a, b) => this.classifyElemToParamConvert(a, b),
    );
  }

  private tryInvocation(
    callId: NodeId, callee: ExprId, name: string, rawArgs: readonly ExprId[], resTy: LocalTypeId,
  ): ExprId | undefined {
    if (name !== "call" && name !== "apply" && name !== "bind") return undefined;
    const work = this.work;
    const k = work.kindOf(callee);
    const same = (k === HK_PROP || k === TK_PRIVATE_NAME) && rawArgs.length > 0 &&
      isSameOriginReceiverInSeg(work, asNodeId(work.slotA(callee)), rawArgs[0]!);
    if (!(same ? this.isCallableMemberTarget(callee) : this.isCallableTargetExpr(callee))) return undefined;
    const inv = invocation(callee, rawArgs, name === "apply" ? a => this.buildApplyRawArgs(callId, a) : undefined);
    return withNodeOrigin(work, callId, () => {
      // #methods cannot be shadowed by instance fields. #fields and accessors must still read the function value first.
      if (same && k === TK_PRIVATE_NAME) {
        const base = asNodeId(work.slotA(callee));
        const key = this.normalizeHashPrivateName(asStrId(work.slotB(callee)));
        const owner = this.resolvePrivateOwnerClass(base, key);
        const method = this.lookupPrivateAccessorOrMethod(owner, key, "method");
        if (method !== undefined && (method.flags & DECL_FLAG_STATIC) === 0) {
          const stmts: StmtId[] = [];
          const recv = this.snapshot(this.brandCheckedReceiver(this.ensureReceiverExpr(base, owner), owner, key), stmts);
          const sig = this.packSigOf(this.ensureLocalTypeForDecl(method), inferExprType(work, callee), inv.args);
          const ref = this.ensureDefRefForDecl(method);
          work.freeNode(inv.receiver!);
          work.freeNode(callee);
          const direct = (ty: LocalTypeId, args: readonly ExprId[]) =>
            this.ed.callDirect(ty, ref, [this.tb.ident(recv.typeId, recv.bind), ...args]);
          if (name === "bind") return this.bindArrow(callId, inv.args, stmts, sig, resTy, direct, false, this.snapshot(this.ed.closure(sig, ref, []), stmts));
          const plan = this.lowerCallArguments(callId, inv.args, sig, REST_PACK_ALWAYS);
          return this.wrapWithSetup(resTy, [...stmts, ...plan.setupStmts], direct(resTy, plan.args));
        }
      }
      const free = inv.receiver === undefined || this.isFreeThisArg(callee, inv.receiver);
      if (free && name !== "bind") return this.lowerFreeThisCallOrApply(callId, callee, inv.receiver, inv.args, NO_TARGS, resTy);
      return this.lowerInvocation(callId, inv, resTy, NO_TARGS, name === "bind", free);
    });
  }

  private lowerInvocation(
    callId: NodeId, { callee, receiver, args }: Invocation, resTy: LocalTypeId, targs: readonly LocalTypeId[],
    bind: boolean, free: boolean,
  ): ExprId {
    const setup: StmtId[] = [];
    const sig = inferExprType(this.work, callee);
    const fnVal = this.visitExpr(callee);
    const fn = this.snapshot(fnVal, setup, sig === NO_TYPE ? inferExprType(this.work, fnVal) : sig);
    let recv: SynthLocal | undefined;
    if (receiver !== undefined) {
      if (free) {
        const effect = extractVoidSideEffectExprInSeg(this.work, receiver);
        if (effect !== undefined) setup.push(this.ed.exprStmt(this.visitExpr(effect)));
        this.work.freeNode(receiver);
      } else recv = this.snapshot(this.visitExpr(receiver), setup);
    }
    const call = (ty: LocalTypeId, values: readonly ExprId[], spread: boolean) => {
      const read = (t: SynthLocal) => bind ? this.tb.ident(t.typeId, t.bind) : this.readTemp(t);
      return this.closureCall(ty, read(fn), recv === undefined ? values : [read(recv), ...values],
        targs, spread, recv === undefined ? 0 : FLAG_CALL_THIS);
    };
    if (bind) return this.bindArrow(callId, args, setup, fn.typeId, resTy, call, true, fn);
    const plan = this.lowerCallArguments(callId, args, fn.typeId, REST_FLAT);
    return this.wrapWithSetup(resTy, [...setup, ...plan.setupStmts], call(resTy, plan.args, plan.spreadTail === true));
  }

  private lowerCall(callId: NodeId): ExprId {
    return this.dispatchCall(callId, copyCallArgs(this.work, callId));
  }

  // Imports can carry the whole overload set. The defining segment owns
  // the one implementation signature, also the ABI of a first-class value.
  private stdImplementation(ref: DefRef): LocalTypeId {
    const decl = this.program.decls.resolveAndGet(this.program.decls.canonicalDefKey(this.work.resolveDefKey(ref)));
    if (!decl || PLATFORM_MODULE_TABLE.get(decl.moduleKey)?.visibility !== "public" || (decl.flags & DECL_FLAG_AMBIENT)) return NO_TYPE;
    return decl.moduleKey === this.work.moduleKey ? decl.localTypeId : this.importer.importType(decl.moduleKey, decl.localTypeId);
  }

  private functionValueType(ref: DefRef, type: LocalTypeId): LocalTypeId {
    const t = this.typeTable.getType(type);
    if (t?.tag !== TY_FUNC || t.signatures.length < 2) return type;
    const impl = this.stdImplementation(ref);
    return impl !== NO_TYPE ? impl : type;
  }

  // A non-generic std implementation consumes no source type arguments. Its
  // specialization argument is the single signature selected by GetResolvedSignature.
  // `implementation` is the merged entry's own signature: a public platform module's export by default, or the std implementation
  // a lib static path binds to (tryStdStaticCall).
  private directCall(ret: LocalTypeId, ref: DefRef, args: readonly ExprId[], targs: readonly LocalTypeId[], site: LocalTypeId, impl: LocalTypeId,
    implementation: LocalTypeId = this.stdImplementation(ref)): ExprId {
    const call = (types: readonly LocalTypeId[]) => this.ed.callDirect(ret, ref, args, types);
    if (site === impl || site === NO_TYPE || impl === NO_TYPE) return call(targs);
    const table = this.typeTable;
    const fn = table.getType(implementation);
    if (fn?.tag !== TY_FUNC || fn.signatures.length !== 1 || fn.signatures[0]!.typeParams.length) return call(targs);
    const resolved = table.getType(site);
    if (resolved?.tag !== TY_FUNC || resolved.signatures.length !== 1 || fn.signatures[0]!.thisType || resolved.signatures[0]!.thisType) return call([]);
    const main = fn.signatures[0]!, sig = resolved.signatures[0]!;
    if (sig.typeParams.length || main.params.some(p => p.rest) || sig.params.some(p => p.rest) ||
        sig.params.length > main.params.length || main.params.slice(sig.params.length).some(p => !p.optional)) return call([]);
    // A single concrete return also distinguishes overloads whose parameter
    // is optional or itself a union (e.g. an encoding or an options object).
    const result = table.getType(sig.returnType);
    let concrete = sig.params.length < main.params.length || (main.returnType !== sig.returnType &&
      result?.tag !== TY_UNION && result?.tag !== TY_UNKNOWN && sig.params.some((p, i) => p.type !== main.params[i]!.type));
    for (let i = 0; i < sig.params.length; i++) {
      const p = sig.params[i]!;
      if (p.optional) continue;
      const t = table.getType(p.type);
      const arg = args[i];
      if (arg === undefined) return call([]);
      // A type assertion or a mutable alias is not a compile-time constant.
      // Only fresh data properties may supply literal facts to MIR.
      if (t?.tag === TY_LIT && !this.matchesLiteral(arg, p.type)) return call([]);
      if (t?.tag === TY_OBJECT) {
        for (const m of t.members) {
          if (m.sym || (m.flags & MEM_OPTIONAL) || table.getType(m.type)?.tag !== TY_LIT) continue;
          if (this.work.kindOf(arg) !== HK_OBJECT_LIT) return call([]);
          let found = false;
          for (let j = 0; j < readSliceLen(this.work, arg); j++) {
            const field = readSliceAt(this.work, arg, j);
            if (this.work.kindOf(field) !== HK_OBJ_PROP) return call([]);
            if (this.work.strings.get(asStrId(this.work.slotB(field))) === m.name)
              found = this.matchesLiteral(asExprId(this.work.slotA(field)), m.type);
          }
          if (!found) return call([]);
          if (p.type !== main.params[i]!.type) concrete = true;
        }
      }
      const wide = table.getType(main.params[i]!.type);
      if (p.type !== main.params[i]!.type && (t?.tag === TY_LIT ||
          ((wide?.tag === TY_UNION || wide?.tag === TY_UNKNOWN) && t?.tag !== TY_UNION && t?.tag !== TY_UNKNOWN))) concrete = true;
    }
    return call(concrete ? [site] : []);
  }

  /** The resolved signature selects by a literal: some required parameter has a literal type, or is an object with a literal member. */
  private literalOverload(site: LocalTypeId): boolean {
    const t = this.typeTable.getType(site);
    return t?.tag === TY_FUNC && t.signatures.length === 1 &&
      t.signatures[0]!.params.some(p => {
        const e = p.optional || p.rest ? undefined : this.typeTable.getType(p.type);
        return e?.tag === TY_LIT || literalMembers(e, id => this.typeTable.getType(asLocalTypeId(id))) !== undefined;
      });
  }

  private matchesLiteral(arg: ExprId, type: LocalTypeId): boolean {
    const t = this.typeTable.getType(type);
    if (t?.tag !== TY_LIT) return false;
    const work = this.work;
    const k = work.kindOf(arg);
    if (t.lit.kind === LIT_STRING) return k === HK_LIT_STR && readLitStr(work, work.at(arg, HK_LIT_STR)) === t.lit.value;
    if (t.lit.kind === LIT_BOOLEAN) return k === HK_LIT_BOOL && readLitBool(work, work.at(arg, HK_LIT_BOOL)) === t.lit.value;
    return t.lit.kind === LIT_NUMBER && k === HK_LIT_NUM && readLitNum(work, work.at(arg, HK_LIT_NUM)) === t.lit.value;
  }

  protected dispatchCall(callId: NodeId, rawArgs: readonly ExprId[]): ExprId {
    const work = this.work;
    const resTy = work.typeOf(callId);
    const rawCallee = asExprId(work.slotA(callId));
    const targs = copyCallTypeArgs(work, callId);
    const calleeSigTy = inferExprType(work, rawCallee);
    const ck = work.kindOf(rawCallee);

    if ((work.flagsOf(callId) & FLAG_CALL_THIS) !== 0) {
      const out = withNodeOrigin(work, callId, () =>
        this.lowerInvocation(callId, invocation(rawCallee, rawArgs), resTy, targs, false, false));
      work.freeNode(callId);
      return out;
    }

    // A checked member reference still supplies this; check the retrieved value, not its receiver.
    let member = rawCallee;
    while (work.kindOf(member) === HK_CONVERT) member = asExprId(work.slotA(member));
    const memberKind = work.kindOf(member);
    if ((memberKind === HK_ELEM || (member !== rawCallee && (memberKind === HK_PROP || memberKind === TK_PRIVATE_NAME))) &&
      this.std?.pathOf(asExprId(work.slotA(member))) === undefined) return this.callMemberValue(callId, member, rawArgs, targs);

    // 1. super.m(...) -> HK_CALL_SUPER
    if (ck === TK_SUPER_PROP) {
      const rawRecv = asNodeId(work.slotA(rawCallee));
      const propName = work.strings.get(asStrId(work.slotB(rawCallee)));
      const enclosing = this.currentEnclosingClassDef();
      const { targetId, decl } = this.resolveSuperMemberTarget(propName, "method");
      if (decl === undefined && superChainIsClosedInProgram(this.program, enclosing)) {
        // no class on the base prototype chain implements it (`m?(): R;`): super.m is undefined, calling it throws
        const thrown = withNodeOrigin(work, callId, (): ExprId => {
          const plan = this.lowerCallArguments(callId, rawArgs, calleeSigTy);
          return this.throwNotAFunction(resTy, [...plan.setupStmts], plan.args, `(intermediate value).${propName}`);
        });
        if (rawRecv !== NO_NODE) work.freeNode(rawRecv);
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return thrown;
      }
      // a getter or a static field: the value it holds is what is called
      if (decl !== undefined && decl.kind !== DECL_METHOD) return this.callMemberValue(callId, rawCallee, rawArgs, targs);
      const sigTy = this.packSigOf(decl !== undefined ? this.ensureLocalTypeForDecl(decl) : NO_TYPE, calleeSigTy, rawArgs);
      const out = withNodeOrigin(work, callId, (): ExprId => {
        const setup: StmtId[] = [];
        const recv = this.ensureReceiverExpr(rawRecv, enclosing);
        if (decl?.kind === DECL_METHOD && (decl.flags & DECL_FLAG_STATIC) !== 0 && this.std) {
          const fn = this.snapshot(this.staticSuperValue(decl, sigTy, this.ed.closure(sigTy, asDefRef(targetId), [])), setup);
          const plan = this.lowerCallArguments(callId, rawArgs, sigTy, REST_FLAT);
          return this.wrapWithSetup(resTy, [...setup, ...plan.setupStmts],
            this.closureCall(resTy, this.readTemp(fn), [recv, ...plan.args], targs, plan.spreadTail, FLAG_CALL_THIS));
        }
        const plan = this.lowerCallArguments(callId, rawArgs, sigTy);
        const recvExpr = this.holdBeforeArgSetup("superCallRecv", recv, plan.setupStmts, setup);
        return this.wrapWithSetup(resTy, setup, this.superMemberCall(resTy, recvExpr, targetId, decl, plan.args, targs));
      });
      work.freeNode(rawCallee);
      work.freeNode(callId);
      return out;
    }

    // 2. recv.#m(...) -> private method HK_CALL_DIRECT(methodDefRef, [recv, ...args]); private closure field -> HK_CALL_CLOSURE
    if (ck === TK_PRIVATE_NAME) {
      const rawRecv = asNodeId(work.slotA(rawCallee));
      const privName = this.normalizeHashPrivateName(asStrId(work.slotB(rawCallee)));
      const ownerDef = this.resolvePrivateOwnerClass(rawRecv, privName);
      const privMethodDecl = this.lookupPrivateAccessorOrMethod(ownerDef, privName, "method");
      if (privMethodDecl !== undefined) {
        const methodRef = this.ensureDefRefForDecl(privMethodDecl);
        const methodSigTy = this.packSigOf(this.ensureLocalTypeForDecl(privMethodDecl), calleeSigTy, rawArgs);
        // Static private method (`C.#m()`): the receiver must be === C (static brand); evaluate, then check, then evaluate the arguments;
        // one that uses this takes the class value as this (FLAG_CALL_THIS), otherwise no receiver is passed.
        const isStatic = (privMethodDecl.flags & DECL_FLAG_STATIC) !== 0;
        const out = withNodeOrigin(work, callId, (): ExprId => {
          const setup: StmtId[] = [];
          if (isStatic) {
            const r = this.staticPrivateReceiver(rawRecv, ownerDef, privName, "read");
            setup.push(...r.setup);
            const takesThis = staticDeclTakesThis(this.typeTable, privMethodDecl, this.ensureLocalTypeForDecl(privMethodDecl));
            let thisExpr: ExprId | undefined;
            const checkedThis = takesThis ? r.checked() : undefined;
            if (!takesThis && !r.literal) setup.push(this.ed.exprStmt(r.checked()));
            const plan = this.lowerCallArguments(callId, rawArgs, methodSigTy);
            if (checkedThis !== undefined) thisExpr = this.holdBeforeArgSetup("privCallRecv", checkedThis, plan.setupStmts, setup);
            else pushAll(setup, plan.setupStmts);
            const call = thisExpr !== undefined
              ? this.ed.callDirectThis(resTy, methodRef, thisExpr, plan.args, targs)
              : this.ed.callDirect(resTy, methodRef, plan.args, targs);
            return this.wrapWithSetup(resTy, setup, call);
          }
          const recv = this.brandCheckedReceiver(this.ensureReceiverExpr(rawRecv, ownerDef), ownerDef, privName);
          const plan = this.lowerCallArguments(callId, rawArgs, methodSigTy);
          const recvExpr = this.holdBeforeArgSetup("privCallRecv", recv, plan.setupStmts, setup);
          return this.wrapWithSetup(resTy, setup, this.ed.callDirect(resTy, methodRef, [recvExpr, ...plan.args], targs));
        });
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return out;
      }

      return this.callMemberValue(callId, rawCallee, rawArgs, targs);
    }

    // 3. recv.prop(...) -> primitive HK_INTRINSIC / static function HK_CALL_DIRECT / dictionary closure HK_CALL_CLOSURE / instance method HK_CALL_METHOD
    if (ck === HK_PROP) {
      const propNode = work.at(rawCallee, HK_PROP);
      const rawRecv = readPropObject(work, propNode);
      const propStr = readPropNameId(work, propNode);
      const propName = work.strings.get(propStr);

      const priv = this.privateInstanceMember(rawRecv, propName, "method");
      if (priv !== undefined) {
        const setup: StmtId[] = [];
        const visitedRecv = this.visitExpr(rawRecv);
        const sig = this.packSigOf(this.ensureLocalTypeForDecl(priv), calleeSigTy, rawArgs);
        const plan = this.lowerCallArguments(callId, rawArgs, sig, REST_PACK_ALWAYS);
        const recv = this.holdBeforeArgSetup("privCallRecv", visitedRecv, plan.setupStmts, setup);
        const call = this.ed.callDirect(resTy, this.ensureDefRefForDecl(priv), [recv, ...plan.args], targs);
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return this.wrapWithSetup(resTy, setup, call);
      }

      const invoked = this.tryInvocation(callId, rawRecv, propName, rawArgs, resTy);
      if (invoked !== undefined) {
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return invoked;
      }

      const intrSpec = this.tryLookupMemberIntrinsicSpec(rawRecv, propName);
      if (intrSpec !== undefined) {
        const applied = this.applyIntrinsicSpecToCall(callId, intrSpec, rawArgs, targs, calleeSigTy, resTy);
        if (applied !== undefined) {
          const alias = this.std?.aliasRoot(rawRecv);
          const read = alias === undefined ? undefined : this.visitExpr(asExprId(alias));
          const result = read === undefined ? applied : withNodeOrigin(work, callId, () => this.ed.seq(resTy, read, applied));
          if (read !== rawRecv) work.freeNode(rawRecv);
          work.freeNode(rawCallee);
          work.freeNode(callId);
          return result;
        }
      }

      const staticRecvRef = this.resolveStaticReceiverDefRef(rawRecv);
      const resolution = this.memberAt(rawRecv, propName);
      if (staticRecvRef !== undefined && staticRecvRef !== NO_DEF) {
        const expDecl = namespaceExportInProgram(this.program, work, staticRecvRef, propName);
        if (expDecl !== undefined) {
          const targetRef = this.ensureDefRefForDecl(expDecl);
          const direct = expDecl.kind === DECL_FUNC;
          const sigTy = direct ? this.packSigOf(this.ensureLocalTypeForDecl(expDecl), calleeSigTy, rawArgs) : calleeSigTy !== NO_TYPE ? calleeSigTy : this.ensureLocalTypeForDecl(expDecl);
          const out = withNodeOrigin(work, callId, (): ExprId => {
            const plan = this.lowerCallArguments(callId, rawArgs, sigTy, direct ? REST_PACK : REST_FLAT);
            if (direct) {
              return this.wrapWithSetup(resTy, plan.setupStmts, this.directCall(resTy, targetRef, plan.args, targs, calleeSigTy, this.ensureLocalTypeForDecl(expDecl)));
            }
            return this.wrapWithSetup(resTy, plan.setupStmts, this.closureCall(resTy, this.namespaceRead(sigTy, targetRef, expDecl.kind), plan.args, targs, plan.spreadTail));
          });
          work.freeNode(rawRecv);
          work.freeNode(rawCallee);
          work.freeNode(callId);
          return out;
        }

        // A lib class already has a direct binding. Use the class call below
        // so methods such as TypedArray.from receive the constructor as this.
        // A free std call would discard it, and open lookup would retain every
        // unrelated static method with the same name.
        if (resolution.side === "static" &&
            (!this.std || resolution.fallback === "own" || this.std.pathOf(rawRecv) !== undefined)) {
          const staticDecl = resolution.descriptor;
          if (staticDecl?.kind === DECL_METHOD) {
            const staticMethodRef = this.ensureDefRefForDecl(staticDecl);
            // packed by the method's implementation (a lib static method implemented by std: `Date.UTC(y, m, d)` →
            // `static UTC(...args)`; an overloaded user method)
            const declTy = this.ensureLocalTypeForDecl(staticDecl);
            const sigTy = this.packSigOf(declTy, calleeSigTy, rawArgs);
            // a static method that uses `this` gets the class it is called through (`Sub.m()`: Sub); the class
            // name is a value here (t6-classes makes it the class value)
            const takesThis = staticDeclTakesThis(this.typeTable, staticDecl, this.ensureLocalTypeForDecl(staticDecl));
            const out = withNodeOrigin(work, callId, (): ExprId => {
              const recvExpr = takesThis ? this.visitExpr(rawRecv) : undefined;
              const plan = this.lowerCallArguments(callId, rawArgs, sigTy);
              const call = recvExpr !== undefined
                ? this.ed.callDirectThis(resTy, staticMethodRef, recvExpr, plan.args, targs)
                : this.directCall(resTy, staticMethodRef, plan.args, targs, calleeSigTy, declTy);
              return this.wrapWithSetup(resTy, plan.setupStmts, call);
            });
            if (!takesThis) work.freeNode(rawRecv);
            work.freeNode(rawCallee);
            work.freeNode(callId);
            return out;
          }
        }
      }

      // The lib path binding drops the receiver. A static method of the receiver's class that uses `this`
      // (`new this(…)` in Uint8Array.of / from) takes the receiver-aware call below, which passes the class.
      const staticDecl = resolution.side === "static" && resolution.descriptor?.kind === DECL_METHOD ? resolution.descriptor : undefined;
      const needsReceiver = staticDecl !== undefined &&
        staticDeclTakesThis(this.typeTable, staticDecl, this.ensureLocalTypeForDecl(staticDecl));
      const stdStatic = needsReceiver ? undefined : this.tryStdStaticCall(callId, rawCallee, rawRecv, propName, rawArgs, calleeSigTy, resTy);
      if (stdStatic !== undefined) return stdStatic;

      // a function under an index-signature key (no declared member of that name): read it, call it as a closure (the
      // key lives in the object's ext table)
      const recvTy = inferExprType(work, rawRecv);
      if (this.hasStringIndex(recvTy) && !hasDeclaredDataProperty(this.typeTable, this.program, work.moduleKey, this.importer, recvTy, propName)) {
        const out = withNodeOrigin(work, callId, (): ExprId => {
          const fnVal = this.ed.prop(calleeSigTy !== NO_TYPE ? calleeSigTy : this.typeTable.internUnknown(), this.visitExpr(rawRecv), propStr);
          return this.callValue(callId, fnVal, calleeSigTy, rawArgs, targs, resTy);
        });
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return out;
      }

      // Static function property call on a compound component callable object (e.g. Button.Group(props)) -> HK_CALL_CLOSURE(HK_PROP(Button, "Group"), args)
      if (isStaticPropOnCallableReceiver(this.typeTable, this.program, work.moduleKey, this.importer, inferExprType(work, rawRecv), propName)) {
        const propValExpr = this.lowerPropRead(rawCallee);
        const out = withNodeOrigin(work, callId, () => this.callValue(callId, propValExpr, calleeSigTy, rawArgs, targs, resTy));
        work.freeNode(callId);
        return out;
      }

      // The callee is a getter (not a method): JS reads the property first (the getter runs here and may throw) then evaluates arguments, but the dispatch table reads it after the arguments. Put the receiver
      // in a temporary, read the function value, call it as a closure with the receiver as this_val (FLAG_CALL_THIS, as the dispatch table does for getters).
      const parts = this.std?.ownerParts(resolution.receiver, propName);
      if ((parts === undefined || parts.has(OBJECT_PART)) &&
          (resolution.side === "dynamic" || resolution.descriptor?.kind === DECL_GETTER ||
           // a field holding a function is read before the arguments run, which may write it
           (resolution.descriptor?.kind === DECL_FIELD && !rawArgs.every(arg => isEffectFreeToDrop(work, arg))) ||
           (resolution.fallback === "prototype" && this.std))) {
        const out = withNodeOrigin(work, callId, (): ExprId => {
          const recvTy = inferExprType(work, rawRecv);
          // With no effectful argument, a prototype send can reuse the receiver binding.
          // A getter or a nontrivial argument still requires a snapshot before evaluation.
          // A type parameter names no member kind: its value may answer with a getter, which a send runs after the arguments.
          // Without arguments there is no order to keep, and the send binds to the class once `T` is instantiated.
          const typeParam = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, recvTy))?.tag === TY_TPARAM;
          const pureSend = parts === undefined && resolution.descriptor === undefined && (typeParam ? rawArgs.length === 0 :
            resolution.side === "instance" && resolution.fallback === "prototype" && rawArgs.every(arg => isEffectFreeToDrop(work, arg)));
          const param = pureSend && work.kindOf(rawRecv) === TK_IDENT ? asBindingId(work.slotA(rawRecv)) : undefined;
          const setup: StmtId[] = [];
          let recvTmp: SynthLocal;
          if (param && (work.getBind(param).kindAndFlags & 0xff) === BIND_PARAM) {
            recvTmp = { bind: param, typeId: recvTy, sourceName: asStrId(work.slotB(rawRecv)) };
            work.freeNode(rawRecv);
          } else {
            recvTmp = work.allocTemp("t5_gRecv", this.tempSeq++, recvTy !== NO_TYPE ? recvTy : this.typeTable.internUnknown());
            setup.push(this.ed.letStmt(recvTmp.bind, this.visitExpr(rawRecv), VAR_CONST));
          }
          // GetValue precedes arguments; the callable check belongs to the eventual call.
          const fnTy = this.typeTable.internUnknown();
          const std = this.std;
          const objectRead = parts === undefined ? undefined
            : std!.objectMethodRead(fnTy, () => this.readTemp(recvTmp), propName, parts,
              () => this.ed.prop(fnTy, this.readTemp(recvTmp), propStr));
          // An instance method of the receiver's class (not an accessor): a shadowing data property in the object's
          // extension is the only other value the read can select. The receiver-typed read already returns that
          // value, so the choice is made by the extension (`shadowed`), before the arguments run (GetValue precedes them).
          const method = objectRead === undefined && resolution.side === "instance" && resolution.fallback === "prototype" &&
            resolution.descriptor?.kind === DECL_METHOD ? resolution.descriptor : undefined;
          let ownTmp: SynthLocal | undefined;
          if (method !== undefined || pureSend) {
            const boolTy = this.typeTable.internBoolean();
            const own = this.ed.unary(boolTy, UOP_NOT, this.lang(LANG_SHADOWED, boolTy,
              [this.readTemp(recvTmp), this.ed.litStrId(this.typeTable.internString(), propStr)]));
            ownTmp = this.work.allocTemp("t5_gOwn", this.tempSeq++, boolTy);
            setup.push(this.ed.letStmt(ownTmp.bind, own, VAR_CONST));
          }
          // Only a shadowing data property is read as a value here; the class's method is reached by its send.
          const fnTmp = this.work.allocTemp("t5_gFn", this.tempSeq++, fnTy);
          const fnValue = this.readMember(fnTy, recvTmp, propStr, resolution, objectRead);
          setup.push(this.ed.letStmt(fnTmp.bind, ownTmp === undefined ? fnValue
            : this.ed.cond(fnTy, this.readTemp(ownTmp), this.ed.litUndef(this.typeTable.internUndefined()), fnValue), VAR_CONST));
          const plan = this.lowerCallArguments(callId, rawArgs, calleeSigTy, REST_FLAT);
          for (let i = 0; i < plan.setupStmts.length; i++) setup.push(plan.setupStmts[i]!);
          const callObject = (r: ExprId, a: readonly ExprId[]): ExprId =>
            this.closureCall(resTy, this.readTemp(fnTmp), [r, ...a], targs, plan.spreadTail, FLAG_CALL_THIS);
          const call = ownTmp !== undefined ? this.selectedMethodCall(resTy, recvTmp, ownTmp,
              propStr, plan.args, plan.spreadTail === true, targs, setup, callObject)
            : objectRead === undefined ? callObject(this.readTemp(recvTmp), plan.args)
            : std!.dispatchUnion(resTy, this.readTemp(recvTmp), plan.args, propName, parts!, callObject, plan.spreadTail === true);
          if (call === undefined) throw new Error("t5: prepared object callee has no owner dispatch");
          return this.wrapWithSetup(resTy, setup, call);
        });
        work.freeNode(rawCallee);
        work.freeNode(callId);
        return out;
      }

      const out = withNodeOrigin(work, callId, (): ExprId => {
        const setup: StmtId[] = [];
        const recv = this.visitExpr(rawRecv);
        // Method call arguments are flat like indirect calls: the dispatch adapter entry packs rest parameters by the implementation hit; dynamic spread sets
        // FLAG_CALL_SPREAD; when bound to a std implementation they are packed by its signature (methodCall).
        const plan = this.lowerCallArguments(callId, rawArgs, calleeSigTy, REST_FLAT);
        const recvExpr = this.holdBeforeArgSetup("mRecv", recv, plan.setupStmts, setup);
        return this.wrapWithSetup(resTy, setup, this.methodCall(resTy, recvExpr, propStr as number, plan.args, plan.spreadTail === true, targs, parts));
      });
      work.freeNode(rawCallee);
      work.freeNode(callId);
      return out;
    }

    // 4. fn(...) -> primitive HK_INTRINSIC / static function HK_CALL_DIRECT
    if (ck === TK_IDENT || ck === HK_GLOBAL_GET) {
      const directHit = this.resolveDirectStaticFuncTarget(rawCallee);
      if (directHit !== undefined) {
        if (directHit.intrSpec !== undefined) {
          const applied = this.applyIntrinsicSpecToCall(callId, directHit.intrSpec, rawArgs, targs, calleeSigTy, resTy);
          if (applied !== undefined) { work.freeNode(rawCallee); work.freeNode(callId); return applied; }
        }
        if (directHit.targetRef !== NO_DEF) {
          const libImpl = this.std?.libFuncImpl(directHit.targetRef);
          // Arguments are packed by the implementation signature of the callee declaration; functions declared in lib and implemented by std call the implementation.
          const out = libImpl !== undefined
            ? this.stdLibFuncCall(callId, rawCallee, libImpl, rawArgs, directHit.sigTy, targs, resTy)
            : withNodeOrigin(work, callId, (): ExprId => {
              const impl = this.declTypeOfTarget(directHit.targetRef);
              const plan = this.lowerCallArguments(callId, rawArgs, this.packSigOf(impl, directHit.sigTy, rawArgs));
              const call = this.directCall(resTy, directHit.targetRef, plan.args, targs, calleeSigTy, impl);
              // a native property operation (receiver, key, …): reachability judges the key (fe/assemble/open-keys.ts)
              if (plan.args[1] !== undefined && isRtPropertyBinding(work, directHit.targetRef)) work.setFlags(call, work.flagsOf(call) | FLAG_CALL_OPEN_KEY);
              return this.wrapWithSetup(resTy, plan.setupStmts, call);
            });
          work.freeNode(rawCallee);
          work.freeNode(callId);
          return out;
        }
      }
    }

    // 5. First-class function value / local closure -> HK_CALL_CLOSURE (a callee whose lib path has `P call` calls the std implementation directly)
    const stdCall = this.tryStdCallValue(callId, rawCallee, rawArgs, calleeSigTy, resTy);
    if (stdCall !== undefined) {
      work.freeNode(callId);
      return stdCall;
    }
    const out = withNodeOrigin(work, callId, () => this.callValue(callId, this.visitExpr(rawCallee), calleeSigTy, rawArgs, targs, resTy));
    work.freeNode(callId);
    return out;
  }

  // ---- 3.7 TK_NEW -> HK_NEW_DIRECT, HK_SUPER_CTOR and binary / assignment / read-write splitting ----

  protected resolveStaticNewClassTarget(rawCallee: ExprId): { readonly classRef: DefRef; readonly classDef: DefKey } | undefined {
    const work = this.work;
    const propRecvRef =
      work.kindOf(rawCallee) === HK_PROP ? this.resolveStaticReceiverDefRef(readPropObject(work, work.at(rawCallee, HK_PROP))) : undefined;
    const hit = resolveStaticNewClassInProgram(work, this.program, this.localDeclRefByBind, propRecvRef, rawCallee);
    if (hit === undefined) return undefined;
    const classRef = hit.classRef ?? (hit.expDecl !== undefined ? this.ensureDefRefForDecl(hit.expDecl) : NO_DEF);
    return classRef !== NO_DEF ? { classRef, classDef: hit.classDef } : undefined;
  }

  protected lowerNew(newId: NodeId): ExprId {
    const work = this.work;
    const resTy = work.typeOf(newId);
    const rawCallee = asExprId(work.slotA(newId));
    const rawArgs = copyCallArgs(work, newId);
    const targs = copyCallTypeArgs(work, newId);

    if ((work.flagsOf(newId) & FLAG_WORKER_ENTRY) !== 0) {
      const target = rawArgs[0]!;
      const key = readLitStr(work, work.at(target, HK_LIT_STR)) as ModuleKey;
      const entry = this.program.workerEntryIds.get(key);
      if (entry === undefined) {
        this.diagnostics.push({ code: TSS1088, message: `Worker target ${key} is not a program entry`, pos: work.posOf(newId) });
      } else {
        rawArgs[0] = withNodeOrigin(work, target, () => this.ed.litNum(this.typeTable.internNumber(), entry));
        work.freeNode(target);
      }
    }

    if (work.kindOf(rawCallee) === TK_IDENT || work.kindOf(rawCallee) === HK_GLOBAL_GET) {
      const ref = work.kindOf(rawCallee) === TK_IDENT ? this.localDeclRefByBind.get(asBindingId(work.slotA(rawCallee))) : asDefRef(work.slotA(rawCallee));
      if (ref !== undefined && ref !== NO_DEF) {
        const spec = this.lookupSpec(work.resolveDefKey(ref));
        if (spec?.action === "regex-ctor") {
          const applied = this.applyIntrinsicSpecToCall(newId, spec, rawArgs, targs, inferExprType(work, rawCallee), resTy);
          if (applied !== undefined) { work.freeNode(rawCallee); work.freeNode(newId); return applied; }
        }
      }
    }

    const stdNew = this.tryStdNew(newId, rawCallee, rawArgs, targs, resTy);
    if (stdNew !== undefined) return stdNew;

    const staticClass = this.resolveStaticNewClassTarget(rawCallee);
    if (staticClass !== undefined) {
      const ctorSigTy = this.resolveConstructorSigTypeId(staticClass.classDef);
      const tdzFlags = work.kindOf(rawCallee) === HK_GLOBAL_GET
        ? work.flagsOf(rawCallee) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY)
        : 0;
      const out = withNodeOrigin(work, newId, (): ExprId => {
        const plan = this.lowerCallArguments(newId, rawArgs, ctorSigTy);
        const direct = this.ed.newDirect(resTy, staticClass.classRef, plan.args, targs);
        if (tdzFlags !== 0) work.setFlags(direct, work.flagsOf(direct) | tdzFlags);
        return this.wrapWithSetup(resTy, plan.setupStmts, direct);
      });
      if (work.kindOf(rawCallee) === HK_PROP) work.freeNode(readPropObject(work, work.at(rawCallee, HK_PROP)));
      work.freeNode(rawCallee); work.freeNode(newId);
      return out;
    }

    const calleeSigTy = inferExprType(work, rawCallee);
    const out = withNodeOrigin(work, newId, (): ExprId => {
      const setup: StmtId[] = [];
      const callee = this.visitExpr(rawCallee);
      // new on a dynamic class value becomes, in t6, an HK_CALL_CLOSURE of the `@new` factory closure: arguments are flat like indirect calls.
      const plan = this.lowerCallArguments(newId, rawArgs, calleeSigTy, REST_FLAT);
      const visitedCallee = this.holdBeforeArgSetup("dynCtor", callee, plan.setupStmts, setup);
      const node = this.tb.newExpr(resTy, visitedCallee, plan.args, targs);
      if (plan.spreadTail === true) work.setFlags(node, FLAG_CALL_SPREAD);
      return this.wrapWithSetup(resTy, setup, node);
    });
    work.freeNode(newId);
    return out;
  }

  /**
   * `super(args)`: the target is the superclass (the checker gives its DefRef); arguments are packed by the implementation signature of the first explicit constructor up the chain (same as
   * HK_NEW_DIRECT) and spread is split by it.
   */
  protected lowerSuperCtor(id: NodeId): ExprId {
    const work = this.work;
    const rawArgs = copyCallArgs(work, id);
    const resTy = work.typeOf(id), rawRecv = asExprId(work.slotA(id)), ctorDef = asDefRef(work.extraAt(work.slotB(id))), targs = copyCallTypeArgs(work, id);
    const baseDef = ctorDef !== NO_DEF
      ? this.program.decls.canonicalDefKey(work.resolveDefKey(ctorDef))
      : this.currentEnclosingClassDef() !== undefined ? this.program.classes.getClass(this.currentEnclosingClassDef()!)?.superDef : undefined;
    const ctorSigTy = baseDef !== undefined ? this.resolveConstructorSigTypeId(baseDef) : NO_TYPE;
    const out = withNodeOrigin(work, id, (): ExprId => {
      const recvExpr = this.visitExpr(rawRecv);
      const plan = this.lowerCallArguments(id, rawArgs, ctorSigTy);
      return this.wrapWithSetup(resTy, plan.setupStmts, this.ed.superCtor(resTy, recvExpr, ctorDef, plan.args, targs));
    });
    work.freeNode(id);
    return out;
  }

  protected lowerBinary(id: NodeId): ExprId {
    const work = this.work, binNode = work.at(id, HK_BINARY);
    const op = readBinaryOp(work, binNode), rawLeft = readBinaryLeft(work, binNode), rawRight = readBinaryRight(work, binNode);
    if (op === BOP_IN) {
      if (work.kindOf(rawLeft) === TK_PRIVATE_NAME) return this.lowerPrivateInBrandCheck(id, rawLeft, rawRight);
      // Computed key (`k in o`): std `@lang in(ToPropertyKey(k), o)` (it decides array indices, length, class fields, static slots and ext keys);
      // constant string keys are left to the backend's prop.has (by name table; names not in the row check the object's ext table), which does not list the elements of a typed array.
      if (work.kindOf(rawLeft) !== HK_LIT_STR ||
          (typedArrayIndexString(readLitStr(work, work.at(rawLeft, HK_LIT_STR))) !== undefined && this.std !== undefined && this.mayHoldTypedArray(inferExprType(work, rawRight)))) {
        const out = withNodeOrigin(work, id, (): ExprId => {
          const boolTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : this.typeTable.internBoolean();
          const key = this.ensureStringExpr(this.visitExpr(rawLeft));
          return this.lang(LANG_IN, boolTy, [key, this.visitExpr(rawRight)]);
        });
        work.freeNode(id); return out;
      }
    }
    const left = this.visitExpr(rawLeft), right = this.visitExpr(rawRight);
    if (op === BOP_IN) markSelectorKey(work, left);
    const lt = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, inferExprType(work, left)));
    const rt = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, inferExprType(work, right)));
    const resultType = this.typeTable.getType(work.typeOf(id));
    const stringAdd = op === BOP_ADD && (resultType?.tag === TY_STRING || resultType?.tag === TY_TEMPLATE || resultType?.tag === TY_LIT && resultType.lit.kind === LIT_STRING);
    const compareOp = op === BOP_LT || op === BOP_LE || op === BOP_GT || op === BOP_GE;
    // Only direct homogeneous scalar pairs (and bigint/number) have M1 instructions.
    // The language operation evaluates both operands in order before ToPrimitive.
    const comparison = compareOp ? this.comparison(inferExprType(work, left), inferExprType(work, right)) : "direct";
    if (comparison === "left-never" || comparison === "right-never") {
      // There is no comparison to type or lower. Keep the evaluated prefix,
      // including a throwing right operand, without pulling in @lang compare.
      return withNodeOrigin(work, id, (): ExprId => {
        const boolTy = this.typeTable.internBoolean();
        const stop = comparison === "left-never" ? left : this.ed.seq(inferExprType(work, right), left, right);
        const result = this.ed.seq(boolTy, stop, this.ed.litBool(boolTy, false));
        work.freeNode(id);
        return result;
      });
    }
    if (comparison === "dynamic") {
      return withNodeOrigin(work, id, (): ExprId => {
        const boolTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : this.typeTable.internBoolean();
        const numTy = this.typeTable.internNumber();
        const order = this.lang("compare", numTy, [left, right]);
        work.freeNode(id);
        return this.ed.binary(boolTy, op, order, this.ed.litNum(numTy, 0));
      });
    }
    if (comparison === "numeric" || stringAdd && !(lt?.tag === TY_STRING && rt?.tag === TY_STRING)) {
      // Evaluate both operands before coercing either, as required by relational evaluation.
      const a = work.allocTemp("t5_cmpLeft", this.tempSeq++, inferExprType(work, left));
      const b = work.allocTemp("t5_cmpRight", this.tempSeq++, inferExprType(work, right));
      const setup = [this.ed.letStmt(a.bind, left, VAR_CONST), this.ed.letStmt(b.bind, right, VAR_CONST)];
      const target = stringAdd ? this.typeTable.internString() : this.typeTable.internNumber();
      work.setSlotA(id, this.coerceExpr(target, this.readTemp(a), stringAdd)); work.setSlotB(id, this.coerceExpr(target, this.readTemp(b), stringAdd));
      return this.wrapWithSetup(work.typeOf(id), setup, asExprId(id));
    }
    work.setSlotA(id, left); work.setSlotB(id, right);
    return asExprId(id);
  }

  private comparison(left: LocalTypeId, right: LocalTypeId): string {
    const domain = (ty: LocalTypeId) => structuralFold<LocalTypeId, string>(this.typeTable, ty, "dynamic", (e, id) => {
      if (e.tag === TY_IFACE || e.tag === TY_CLASS) {
        const { moduleKey, declPath } = splitDefKey(e.def);
        if (this.intrinsicLookup.libModules.has(moduleKey) && (declPath === "Date" || declPath === "Number")) return "numeric";
      }
      if (e.tag === TY_NEVER) return "never";
      if (objectBrand(e)) return "object";
      // A machine scalar (an i32 / i64 / f32 storage home, `#length` of a typed array) holds a number.
      if (e.tag === TY_NUMBER || e.tag === TY_MACHINE || e.tag === TY_LIT && e.lit.kind === LIT_NUMBER) return "number";
      if (e.tag === TY_BIGINT || e.tag === TY_LIT && e.lit.kind === LIT_BIGINT) return "bigint";
      return isStringLikeLocalType(this.typeTable, id) ? "string" : "dynamic";
    }, (parts, intersection) => !intersection && parts.every(p => p === parts[0]) ? parts[0]! : "dynamic");
    const a = domain(left), b = domain(right);
    if (a === "never") return "left-never";
    if (b === "never") return "right-never";
    if (a === "numeric" && b === "numeric") return "numeric";
    if (a === "string" && b === "string" ||
        (a === "number" || a === "bigint") && (b === "number" || b === "bigint")) return "direct";
    return "dynamic";
  }

  private lowerPropSet(id: NodeId): ExprId {
    const work = this.work, node = work.at(id, HK_PROP_SET);
    const obj = readPropSetObject(work, node), name = readPropSetNameId(work, node);
    const rhs = this.visitExpr(readPropSetValue(work, node)), resTy = work.typeOf(id);
    this.fitContext(rhs, readSetTargetType(work, node));
    if (work.flagsOf(id) & FLAG_PROP_SET_PRIVATE) return this.lowerPrivateNameWrite(id, obj, name, rhs, resTy);
    const propName = work.strings.get(name);
    const resolution = this.memberAt(obj, propName);
    if ((work.flagsOf(id) & (FLAG_PROP_SET_SUPER | FLAG_PROP_SET_STATIC_DATA)) ||
        (resolution.side === "static" && resolution.writable && resolution.fallback === "prototype")) {
      return this.lowerReceiverWrite(id, obj, name, rhs, resTy, (work.flagsOf(id) & FLAG_PROP_SET_SUPER) !== 0);
    }

    const array = propName === "length" ? this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, inferExprType(work, obj))) : undefined;
    if (array?.tag === TY_ARRAY || array?.tag === TY_TUPLE) {
      const number = this.typeTable.internNumber();
      const noGrow = array.tag !== TY_ARRAY ? 0 : isSubtypeOf(this.typeCtx, array.elem, number) ? 1
        : isSubtypeOf(this.typeCtx, array.elem, this.typeTable.internBoolean()) ? 2 : 0;
      const recv = this.visitExpr(obj);
      const a = work.allocTemp("t5_array", this.tempSeq++, inferExprType(work, recv));
      const n = work.allocTemp("t5_length", this.tempSeq++, inferExprType(work, rhs));
      const set = this.lang("arraySetLength", this.typeTable.internVoid(), [this.readTemp(a), this.readTemp(n), this.ed.litNum(number, noGrow)]);
      const out = this.ed.blockExpr(resTy, [
        this.ed.letStmt(a.bind, recv, VAR_CONST), this.ed.letStmt(n.bind, rhs, VAR_CONST), this.ed.exprStmt(set),
      ], this.readTemp(n));
      work.freeNode(id);
      return out;
    }
    const objTy = inferExprType(work, obj);
    const typedIndex = this.isByteViewType(objTy) ? typedArrayIndexString(propName) : undefined;
    if (typedIndex !== undefined) {
      const out = withNodeOrigin(work, id, () => this.lang(
        typedArrayAccessLang(this.typeTable, this.program, this.intrinsicLookup, objTy, true), resTy,
        [this.visitExpr(obj), this.ed.litNum(this.typeTable.internNumber(), typedIndex), rhs]));
      work.freeNode(id);
      return out;
    }
    const element = this.indexNameAccess(id, obj, propName, resTy, rhs);
    if (element !== undefined) { work.freeNode(id); return element; }
    const bound = this.lowerStaticProperty(id, obj, resolution, rhs);
    if (bound !== undefined) return bound;
    const setter = this.privateInstanceMember(obj, propName, "setter");
    if (setter !== undefined) {
      const recv = this.visitExpr(obj);
      const r = this.work.allocTemp("t5_setterRecv", this.tempSeq++, inferExprType(work, recv)), v = this.work.allocTemp("t5_setterValue", this.tempSeq++, inferExprType(work, rhs));
      const out = this.ed.blockExpr(resTy, [
        this.ed.letStmt(r.bind, recv, VAR_CONST), this.ed.letStmt(v.bind, rhs, VAR_CONST),
        this.ed.exprStmt(this.ed.callDirect(this.typeTable.internVoid(), this.ensureDefRefForDecl(setter), [this.readTemp(r), this.readTemp(v)])),
      ], this.readTemp(v));
      work.freeNode(id);
      return out;
    }
    work.writeExtraAt(work.slotB(id), this.visitExpr(obj));
    work.writeExtraAt(work.slotB(id) + 1, rhs);
    return node;
  }

  private lowerElemSet(id: NodeId): ExprId {
    const work = this.work, node = work.at(id, HK_ELEM_SET);
    const obj = readElemSetObject(work, node), index = readElemSetIndex(work, node);
    const rhs = this.visitExpr(readElemSetValue(work, node)), resTy = work.typeOf(id);
    this.fitContext(rhs, readSetTargetType(work, node));
    const objTy = inferExprType(work, obj);
    const out = this.hasStringIndex(objTy)
      ? withNodeOrigin(work, id, () => this.lang(LANG_SET_PROPERTY, resTy, [
          this.visitExpr(obj), this.ensureStringExpr(this.visitExpr(index)), rhs,
        ]))
      : this.lowerDynamicElem(id, obj, index, resTy, rhs);
    if (out !== undefined) { work.freeNode(id); return out; }
    const loweredIdx = this.visitExpr(index);
    markSelectorKey(work, loweredIdx);
    let loweredObj = this.visitExpr(obj);
    if (isStaticArrayOrTupleType(this.typeTable, objTy) && !isStaticArrayOrTupleType(this.typeTable, inferExprType(work, loweredObj))) {
      loweredObj = withNodeOrigin(work, id, () => this.ed.convert(objTy, CONV_CHECK, loweredObj));
    }
    work.setSlotA(id, loweredObj);
    work.writeExtraAt(work.slotB(id), loweredIdx);
    work.writeExtraAt(work.slotB(id) + 1, rhs);
    return node;
  }

  /**
   * `recv.m(args)` for an instance method of the receiver's class; `selected` is true when the receiver-aware read
   * (readMember) selected that method and not a shadowing data property. Then the call is the class's send, with the
   * callee's result contract (unchecked data narrowed where a consumer unboxes it). Only a shadowing data
   * property takes the closure call and its result check (dynamic function returns). The arguments
   * are evaluated once, after the read (ECMA-262 EvaluateCall).
   */
  private selectedMethodCall(resTy: LocalTypeId, recv: SynthLocal, selected: SynthLocal, name: StrId,
    rawArgs: readonly ExprId[], spreadTail: boolean, targs: readonly LocalTypeId[], setup: StmtId[],
    closureCall: (r: ExprId, a: readonly ExprId[]) => ExprId): ExprId {
    const work = this.work, ed = this.ed;
    const args = rawArgs.map((arg): SynthLocal => {
      const tmp = work.allocTemp("t5_gArg", this.tempSeq++, inferExprType(work, arg));
      setup.push(ed.letStmt(tmp.bind, arg, VAR_CONST));
      return tmp;
    });
    const read = (): ExprId[] => args.map(a => this.readTemp(a));
    const send = this.methodCall(resTy, this.readTemp(recv), name as number, read(), spreadTail, targs, undefined);
    return ed.cond(resTy, this.readTemp(selected), send, closureCall(this.readTemp(recv), read()));
  }

  private memberAt(obj: ExprId, name: string): MemberResolution {
    const cls = this.resolveStaticNewClassTarget(obj)?.classDef;
    return resolveMember(this.program, this.typeTable, inferExprType(this.work, obj), name, cls);
  }

  private lowerStaticProperty(id: NodeId, obj: ExprId, member: MemberResolution, rhs?: ExprId): ExprId | undefined {
    if (member.side !== "static") return undefined;
    const work = this.work;
    const field = member.descriptor?.kind === DECL_FIELD && member.fallback === "own" ? member.descriptor : undefined;
    const decl = field ?? (rhs === undefined ? member.descriptor?.kind === DECL_GETTER ? member.descriptor : undefined : member.setter);
    if (decl === undefined) return undefined;
    const ref = this.ensureDefRefForDecl(decl);
    const resTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : rhs === undefined ? this.ensureLocalTypeForDecl(decl) : inferExprType(work, rhs);
    const takesThis = field === undefined && staticDeclTakesThis(this.typeTable, decl, this.ensureLocalTypeForDecl(decl));
    const out = withNodeOrigin(work, id, (): ExprId => {
      if (field !== undefined) return rhs === undefined ? this.ed.globalGet(resTy, ref) : this.ed.globalSet(resTy, ref, rhs);
      const recv = takesThis ? this.visitExpr(obj) : undefined;
      if (rhs === undefined) return recv === undefined ? this.ed.callDirect(resTy, ref, []) : this.ed.callDirectThis(resTy, ref, recv, []);
      const v = this.work.allocTemp("t5_setterValue", this.tempSeq++, resTy), voidTy = this.typeTable.internVoid();
      const call = recv === undefined ? this.ed.callDirect(voidTy, ref, [this.readTemp(v)])
        : this.ed.callDirectThis(voidTy, ref, recv, [this.readTemp(v)]);
      return this.ed.blockExpr(resTy, [this.ed.letStmt(v.bind, rhs, VAR_CONST), this.ed.exprStmt(call)], this.readTemp(v));
    });
    if (!takesThis) {
      if (work.kindOf(obj) === HK_PROP) work.freeNode(readPropObject(work, work.at(obj, HK_PROP)));
      work.freeNode(obj);
    }
    work.freeNode(id);
    return out;
  }

  private privateInstanceMember(recv: ExprId, name: string, kind: "method" | "getter" | "setter") {
    const ty = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, inferExprType(this.work, recv)));
    const cls = ty?.tag === TY_CLASS ? ty.def : ty?.tag === TY_POLY_THIS ? ty.owner :
      this.work.kindOf(recv) === HK_THIS ? this.currentEnclosingClassDef() : undefined;
    if (cls === undefined) return undefined;
    return lookupPrivateAccessorOrMethodInProgram(this.program, cls, name, kind, "private");
  }

  protected lowerPropRead(id: NodeId): ExprId {
    const work = this.work, propNode = work.at(id, HK_PROP);
    const rawObj = readPropObject(work, propNode), propStr = readPropNameId(work, propNode);
    const propName = work.strings.get(propStr), resTy = work.typeOf(id);
    const objTy = inferExprType(work, rawObj);
    const typedIndex = this.isByteViewType(objTy) ? typedArrayIndexString(propName) : undefined;
    if (typedIndex !== undefined) {
      const out = withNodeOrigin(work, id, () => this.lang(
        typedArrayAccessLang(this.typeTable, this.program, this.intrinsicLookup, objTy, false), resTy,
        [this.visitExpr(rawObj), this.ed.litNum(this.typeTable.internNumber(), typedIndex)]));
      work.freeNode(id);
      return out;
    }

    if (this.hasStringIndex(objTy) && !hasDeclaredDataProperty(this.typeTable, this.program, work.moduleKey, this.importer, objTy, propName)) {
      const out = withNodeOrigin(work, id, () => this.lang(LANG_GET_PROPERTY, resTy, [this.visitExpr(rawObj), this.ed.litStrId(this.typeTable.internString(), propStr)]));
      work.freeNode(id);
      return out;
    }

    const getter = this.privateInstanceMember(rawObj, propName, "getter");
    const member = getter ?? this.privateInstanceMember(rawObj, propName, "method");
    if (member !== undefined) {
      const recv = this.visitExpr(rawObj);
      const ref = this.ensureDefRefForDecl(member);
      const out = getter !== undefined ? this.ed.callDirect(resTy, ref, [recv])
        : this.ed.seq(resTy, this.ed.convert(inferExprType(work, recv), CONV_CHECK, recv), this.ed.closure(resTy, ref, []));
      work.freeNode(id);
      return out;
    }

    const staticRef = this.resolveStaticReceiverDefRef(rawObj);
    const expDecl = namespaceExportInProgram(this.program, work, staticRef, propName);
    if (expDecl !== undefined && expDecl.kind !== DECL_IFACE && expDecl.kind !== DECL_SUPER) {
      const targetRef = this.ensureDefRefForDecl(expDecl), ty = resTy !== NO_TYPE ? resTy : this.ensureLocalTypeForDecl(expDecl);
      const out = withNodeOrigin(work, id, () => expDecl.kind === DECL_FUNC ? this.ed.closure(this.functionValueType(targetRef, ty), targetRef, []) : this.namespaceRead(ty, targetRef, expDecl.kind));
      work.freeNode(rawObj); work.freeNode(id); return out;
    }

    const stdRead = this.tryStdPropRead(id, rawObj, propName, propStr, resTy);
    if (stdRead !== undefined) { work.freeNode(id); return stdRead; }

    const element = this.indexNameAccess(id, rawObj, propName, resTy);
    if (element !== undefined) { work.freeNode(id); return element; }

    const resolution = this.memberAt(rawObj, propName);
    const bound = this.lowerStaticProperty(id, rawObj, resolution);
    if (bound !== undefined) return bound;
    const obj = this.visitExpr(rawObj);
    if (this.std && resolution.fallback !== "own") {
      // A declared function's data slots (TSS1066) cannot shadow an inherited method. A namespace
      // import gives us the function only after visiting the receiver.
      const ref = work.kindOf(obj) === HK_CLOSURE ? asDefRef(work.slotA(obj)) : staticRef;
      const fn = ref === undefined ? undefined : this.program.decls.resolveAndGet(work.resolveDefKey(ref));
      if (fn?.kind === DECL_FUNC && !(fn.flags & DECL_FLAG_AMBIENT) &&
          hasDeclaredDataProperty(this.typeTable, this.program, work.moduleKey, this.importer, objTy, propName)) {
        work.setSlotA(id, obj);
        return asExprId(id);
      }
      const setup: StmtId[] = [];
      const recv = this.snapshot(obj, setup);
      work.freeNode(id);
      return this.ed.blockExpr(resTy, setup, this.readMember(resTy, recv, propStr, resolution));
    }
    work.setSlotA(id, obj);
    return asExprId(id);
  }

  protected lowerElemRead(id: NodeId): ExprId {
    const work = this.work, elemNode = work.at(id, HK_ELEM);
    const rawObj = readElemObject(work, elemNode), rawIdx = readElemIndex(work, elemNode), resTy = work.typeOf(id);

    const objTy = inferExprType(work, rawObj);
    if (this.hasStringIndex(objTy)) {
      const out = withNodeOrigin(work, id, (): ExprId =>
        this.lang(LANG_GET_PROPERTY, resTy, [this.visitExpr(rawObj), this.ensureStringExpr(this.visitExpr(rawIdx))]),
      );
      work.freeNode(id); return out;
    }
    const dynamic = this.lowerDynamicElem(id, rawObj, rawIdx, resTy);
    if (dynamic !== undefined) { work.freeNode(id); return dynamic; }

    const loweredIdx = this.visitExpr(rawIdx);
    markSelectorKey(work, loweredIdx);
    let loweredObj = this.visitExpr(rawObj);
    if (
      (isStaticArrayOrTupleType(this.typeTable, objTy) && !isStaticArrayOrTupleType(this.typeTable, inferExprType(work, loweredObj)))
      || (isStringLikeLocalType(this.typeTable, objTy) && !isStringLikeLocalType(this.typeTable, inferExprType(work, loweredObj)))
    ) {
      loweredObj = withNodeOrigin(work, id, () => this.ed.convert(objTy, CONV_CHECK, loweredObj));
    }
    work.setSlotA(id, loweredObj); work.setSlotB(id, loweredIdx);
    return asExprId(id);

}

}

/** Runtime binding calls in `lith:internal:runtime` whose 2nd argument is a property key that can run a member (open-keys.ts nativeKeyOp). */
function isRtPropertyBinding(work: WorkSeg, ref: DefRef): boolean {
  if (!isImportDefRef(ref)) return false;
  const imp = work.getImport(defRefIndex(ref));
  return imp.moduleKey === "lith:internal:runtime" && nativeKeyOp(imp.declPath) !== 0;
}

/** Two function types put their rest parameter (if any) at the same position. */
function sameRestParam(table: TypeTable, a: LocalTypeId, b: LocalTypeId): boolean {
  return (restParamOf(table, a)?.index ?? -1) === (restParamOf(table, b)?.index ?? -1);
}

// ---- 4. Public pass entry runT5Bind ----

export function runT5Bind(work: WorkSeg, typeTable: TypeTable, program: ProgramIndex, opts?: T5BindOptions): T5BindStats {
  work.types = typeTable; // live table
  const stats = new T5Binder(work, typeTable, program, opts).run();
  return stats;
}
