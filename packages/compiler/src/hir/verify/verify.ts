// verifyTirSeg: the two-level check of TIR. The check of HIR is in verify-hir.ts, what they share in verify-common.ts.
import { bindTypeArguments, inferTypeArgs, substituteLocalType } from "../types/type-subst.ts";

import {
  NO_EXPANSION, NO_NODE, NO_STR, NO_TYPE, asBindingId, asDefRef, asLocalTypeId, asNodeId, asStrId, type ExpansionId,
  type ExprId, type LocalTypeId, type NodeId,
  splitDefKey,
} from "../ids.ts";
import {
  readCallArgAt, readCallArgCount, readCallRecvMember, readCallTypeArgAt, readCallTypeArgCount, readCondElse, readCondThen,
  readHeadSliceAt, readHeadSliceLen, readSliceAt, readSliceLen, readStructSlot,
} from "../tree/ops.ts";
import {
  ALLOW_TIR, AOP_ASSIGN, AOP_SUB, AOP_USHR, ASSERT_AS, ASSERT_SATISFIES, BOP_ADD, BOP_USHR, CAT_CLAUSE, CAT_EXPR, CAT_OBJ_ENTRY,
  CAT_PAT, CAT_STMT, FLAG_FN_ASYNC, FLAG_FN_GENERATOR, FLAG_PAT_REST, HK_ARRAY_LIT, HK_AWAIT, HK_BINARY, HK_BLOCK, HK_BREAK, HK_CASE,
  HK_CATCH, HK_COND, HK_CONTINUE, HK_ELEM, HK_LIT_UNDEF, HK_LOGICAL,
  HK_OBJECT_LIT, HK_OBJ_ACCESSOR, HK_OBJ_PROP, HK_PROP, HK_RETURN, HK_SEQ, HK_SUPER_CTOR, HK_SWITCH, HK_UNARY,
  LOP_AND, LOP_NULLISH, NK_NONE, TK_ARROW_FN, TK_ASSIGN, TK_ASSIGN_LOGICAL, TK_CALL, TK_CLASS_DECL,
  TK_CLASS_EXPR, TK_DELETE, TK_DO_WHILE, TK_DYNAMIC_IMPORT, TK_FN_EXPR, TK_FOR, TK_FOR_IN, TK_FOR_OF, TK_FUNC_DECL, TK_IDENT,
  TK_LABELED, TK_NEW, TK_NO_SUB_TEMPLATE, TK_OBJ_COMPUTED, TK_OBJ_METHOD, TK_OBJ_SHORTHAND, TK_OBJ_SPREAD, TK_OPT_CALL, TK_OPT_CHAIN,
  TK_OPT_ELEM, TK_OPT_PROP, TK_PAT_ARRAY, TK_PAT_ASSIGN, TK_PAT_ELEM, TK_PAT_OBJECT, TK_PAT_PROP, TK_PRIVATE_NAME,
  TK_REGEX, TK_SPREAD, TK_SUPER_PROP, TK_TAGGED_TEMPLATE, TK_TEMPLATE, TK_TYPE_ASSERT, TK_UPDATE, TK_VAR_STMT,
  TK_DECORATOR, TK_JSX_ATTR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD, TK_WHILE, UOP_BIT_NOT, UOP_NEG, UOP_POS, UPD_DEC, UPD_INC, VAR_AWAIT_USING, VAR_LET, isValidNodeKind, schemaOf, unpackKind,
  type NodeKind, type NodeOf,
} from "../schema.ts";
import {
  BIND_CATCH, BIND_CONST, BIND_LET, BIND_PARAM, BIND_TEMP, DECL_CTOR, DECL_FLAG_ASYNC, DECL_FLAG_GENERATOR, DECL_FLAG_LITERAL, DECL_FUNC, DECL_GETTER,
  DECL_METHOD, DECL_SETTER, TreeSeg, defRefIndex, makeLocalDefRef, type ReadableSeg, type WorkSeg,
} from "../tree/segment.ts";
import { isSubtypeOf } from "../types/subtype-driver.ts";
import {
  LIT_BIGINT, MEM_OPTIONAL, TUP_OPT, TUP_REST, TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_CLASS, TY_LIT, TY_NULL, TY_NUMBER, TY_STRING, TY_FUNC, TY_IFACE, TY_INTERSECTION, TY_OBJECT,
  TY_TPARAM, TY_TUPLE, TY_UNDEFINED, TY_UNION, TY_UNKNOWN, TY_VOID, TypeTable, type FuncParam, type LitValue, type TypeEntry,
  type FuncSig,
} from "../types/types.ts";
import {
  TSS0013, TSS0014, TSS0015, TSS0016, TSS0017, isValidStr, isValidBind, isValidDef, isClassDef, isValidLocalDef,
  isSimpleTirLValueKind, unwrapsToTirLoop, verifySharedNode, checkShapeExtraBounds, collectPatternBindings, collectDirectScopeBindings,
  checkTargetTree, verifyCommonSideTables, type TirVerifyDiagCode, type TirVerifyDiag, type SubtypeDivergenceKind,
  type SubtypeDivergence, type VerifyTirOptions, type VerifyTirResult, type JumpTarget,
} from "./verify-common.ts";

export * from "./verify-common.ts";
export { verifyHirSeg } from "./verify-hir.ts";

// ---- 3. Substitution of type parameters in signatures, and compatibility of calls ----

/** Types whose values cannot be called. Others (unknown, a union, a type parameter, an interface) are not judged here. */
const NEVER_CALLABLE: readonly number[] = [TY_NUMBER, TY_STRING, TY_BOOLEAN, TY_BIGINT, TY_LIT, TY_UNDEFINED, TY_NULL, TY_VOID, TY_ARRAY, TY_TUPLE];

/** Types of values that are never falsy. */
const OBJECT_TAGS: readonly number[] = [TY_ARRAY, TY_TUPLE, TY_FUNC, TY_OBJECT, TY_CLASS, TY_IFACE];

/** Array element types without variance-divergent type parameters on checker-made array literals. */
const PLAIN_ELEMENTS: readonly number[] = [TY_NUMBER, TY_STRING, TY_BOOLEAN, TY_BIGINT];

const isFalsy = (lit: LitValue): boolean => lit.kind === LIT_BIGINT ? BigInt(lit.value) === 0n : !lit.value;

function localAdmitsUndefined(table: TypeTable, rawId: LocalTypeId, seen = new Set<LocalTypeId>()): boolean {
  const id = TypeTable.unwrapLocalType(table, rawId);
  if (seen.has(id)) return false;
  seen.add(id);
  const e = table.getType(id);
  if (!e) return false;
  if (e.tag === TY_UNDEFINED || e.tag === TY_VOID || e.tag === TY_UNKNOWN) return true;
  if (e.tag === TY_UNION) return e.members.some((m) => localAdmitsUndefined(table, m, seen));
  if (e.tag === TY_INTERSECTION) return e.members.every((m) => localAdmitsUndefined(table, m, seen));
  return false;
}

interface ExpandedCallParams {
  readonly fixed: readonly { readonly type: LocalTypeId; readonly optional: boolean }[];
  readonly restElem: LocalTypeId | undefined;
}

function expandCallSignatureParams(table: TypeTable, params: readonly FuncParam<LocalTypeId>[]): ExpandedCallParams {
  const fixed: { readonly type: LocalTypeId; readonly optional: boolean }[] = [];
  let restElem: LocalTypeId | undefined;
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (!p.rest) { fixed.push({ type: p.type, optional: p.optional }); continue; }
    const rt = table.getType(TypeTable.unwrapLocalType(table, p.type));
    if (rt?.tag === TY_ARRAY) restElem = rt.elem;
    else if (rt?.tag === TY_TUPLE) {
      for (const el of rt.elements) {
        if (el.kind === TUP_REST) restElem = el.type;
        else fixed.push({ type: el.type, optional: el.kind === TUP_OPT });
      }
    } else restElem = p.type;
  }
  return { fixed, restElem };
}

function extractDeclaredReturnType(table: TypeTable, fnTypeId: LocalTypeId): LocalTypeId {
  if (fnTypeId === NO_TYPE) return NO_TYPE;
  const entry = table.getType(TypeTable.unwrapLocalType(table, fnTypeId));
  if (entry?.tag === TY_FUNC && entry.signatures.length === 1) return entry.signatures[0]!.returnType;
  if (entry?.tag === TY_OBJECT && entry.callSignatures.length === 1) return entry.callSignatures[0]!.returnType;
  return NO_TYPE;
}

// ---- 4. verifyTirSeg ----

export function verifyTirSeg(
  seg: TreeSeg | WorkSeg | ReadableSeg,
  opts: VerifyTirOptions = {},
): VerifyTirResult {
  const diagnostics: TirVerifyDiag[] = [];
  const divergences: SubtypeDivergence[] = [];
  const verifyFull = opts.verifyFull === true;

  const emitDiag = (code: TirVerifyDiagCode, nodeId: NodeId, message: string, overrideExpansion?: ExpansionId, forceUserError = false): void => {
    const exp = overrideExpansion ?? (nodeId !== NO_NODE ? seg.expansionOf(nodeId) : NO_EXPANSION);
    diagnostics.push({
      code, message, moduleKey: seg.moduleKey, nodeId, pos: nodeId !== NO_NODE ? seg.posOf(nodeId) : 0,
      origin: nodeId !== NO_NODE ? seg.originOf(nodeId) : NO_NODE, expansionId: exp,
      isInternalContractError: !forceUserError && exp === NO_EXPANSION,
    });
  };

  if (seg.stage !== "tir") emitDiag(TSS0013, NO_NODE, `verifyTirSeg requires stage "tir", got "${seg.stage}"`);

  let typeTable = opts.typeTable ?? new TypeTable();
  if (opts.typeTable === undefined) {
    try { if (seg.types.size > 0) typeTable = seg.types; }
    catch (err: unknown) { emitDiag(TSS0016, NO_NODE, `Corrupt SEC_TYPES in TIR segment: ${err instanceof Error ? err.message : String(err)}`); }
  }

  let hasAnyMacroNode = seg.hasMacroCalls;
  for (let i = 1; !hasAnyMacroNode && i < seg.nodeCount; i++) {
    if (seg.expansionOf(asNodeId(i)) !== NO_EXPANSION) hasAnyMacroNode = true;
  }

  let scratchTable: TypeTable | undefined;
  const checkLocalSubtype = (subLocal: LocalTypeId, supLocal: LocalTypeId, tableForCheck: TypeTable): boolean => {
    if (subLocal === NO_TYPE || supLocal === NO_TYPE) return false;
    if (tableForCheck === typeTable && opts.typeCtx !== undefined) {
      return isSubtypeOf(opts.typeCtx, subLocal, supLocal);
    }
    return isSubtypeOf(tableForCheck, subLocal, supLocal);
  };

  const reportedBadTypes = new Set<LocalTypeId>();
  const checkedTypeFloor = opts.verifyFull === true ? 0 : opts.preMacroTypeCount ?? 0;
  const modelOptions = {
    stage: "tir",
    isExplicitTypeSyntax: opts.preMacroTypeCount !== undefined,
    // Subtype checking can intern more rows on the scratch table. Only the macro output is explicit.
    explicitTypeRange: { first: (opts.preMacroTypeCount ?? 0) + 1, last: typeTable.size },
  } as const;
  const checkTirTypeAt = (tid: LocalTypeId, atNode: NodeId, contextDesc: string): boolean => {
    if ((tid as number) > 0 && (tid as number) <= checkedTypeFloor) return true;
    const res = typeTable.checkTypeInModel(tid, modelOptions);
    if (!res.ok) {
      reportedBadTypes.add(tid);
      reportedBadTypes.add(res.offendingTypeId);
      emitDiag(TSS0016, atNode, `Invalid TIR type t${tid} in ${contextDesc} (${res.code}): ${res.reason}`);
      return false;
    }
    return true;
  };

  const { defToBinds, globalVisibleBinds } = verifyCommonSideTables(
    seg,
    (tid, desc) => { checkTirTypeAt(tid, NO_NODE, desc); },
    (msg) => emitDiag(TSS0015, NO_NODE, msg, NO_EXPANSION, hasAnyMacroNode),
    (msg) => emitDiag(TSS0013, NO_NODE, msg),
  );

  const visitState = new Uint8Array(seg.nodeCount);
  const ownerSlot = new Int32Array(seg.nodeCount);
  // The TK_CLASS_DECL of a literal class (DECL_FLAG_LITERAL) is appended to the module's roots, but its members are
  // lexically where the literal is and may use the locals there: they are checked where it is constructed, in that scope
  const literalClassDecls = new Map<number, NodeId>();
  const literalClassNodes = new Set<number>();
  for (let i = 0; i < seg.roots.length; i++) {
    const r = asNodeId(seg.roots[i]!);
    if ((r as number) <= 0 || (r as number) >= seg.nodeCount || seg.kindOf(r) !== TK_CLASS_DECL) continue;
    const def = seg.slotA(r);
    if (isValidLocalDef(seg, def) && (seg.getDecl(defRefIndex(asDefRef(def))).flags & DECL_FLAG_LITERAL) !== 0) {
      literalClassDecls.set(def, r);
      literalClassNodes.add(r as number);
    }
  }
  const visitClassMembers = (cls: NodeId, desc: string, activeBinds: ReadonlySet<number>, inFunction: boolean): void => {
    const sliceLen = readHeadSliceLen(seg, cls);
    for (let i = 1; i < sliceLen; i++) {
      visitTirNode(readHeadSliceAt(seg, cls, i), CAT_OBJ_ENTRY | CAT_STMT | CAT_EXPR, cls as number, `${desc}.member[${i - 1}]`, activeBinds, [], NO_TYPE, inFunction);
    }
  };
  /** The members of a literal class see what its literal sees. */
  const visitLiteralClass = (def: number, activeBinds: ReadonlySet<number>, inFunction: boolean): void => {
    const cls = literalClassDecls.get(def);
    if (cls === undefined) return;
    literalClassDecls.delete(def);
    visitClassMembers(cls, "TK_CLASS_DECL", activeBinds, inFunction);
  };
  const funcDeclBodyNodes = new Map<number, NodeId>();

  const recordSubtypeMismatch = (
    reportNode: NodeId,
    macroExp: ExpansionId,
    checkKind: SubtypeDivergenceKind,
    subTid: LocalTypeId,
    supTid: LocalTypeId,
    detail: string,
  ): void => {
    if (macroExp !== NO_EXPANSION) {
      emitDiag(TSS0017, reportNode, detail, macroExp, true);
    } else if (verifyFull) {
      const k = seg.kindOf(reportNode);
      if (k !== NK_NONE) {
        divergences.push({
          moduleKey: seg.moduleKey, nodeId: reportNode, nodeKind: k, checkKind,
          pos: seg.posOf(reportNode), subTypeId: subTid, supTypeId: supTid, detail,
        });
      }
    }
  };

  const resolveLValueStorageType = (lhsId: NodeId): LocalTypeId => {
    if (seg.kindOf(lhsId) === TK_IDENT) {
      const b = seg.slotA(lhsId);
      if (isValidBind(seg, b)) {
        const bt = seg.getBind(asBindingId(b)).typeId;
        if (bt !== NO_TYPE) return bt;
      }
    }
    return seg.typeOf(lhsId);
  };

  const pickMacroBlame = (primary: NodeId, secondary: NodeId, tertiary: NodeId = NO_NODE): {
    readonly blameNode: NodeId; readonly expId: ExpansionId;
  } => {
    const e1 = primary !== NO_NODE ? seg.expansionOf(primary) : NO_EXPANSION;
    if (e1 !== NO_EXPANSION) return { blameNode: primary, expId: e1 };
    const e2 = secondary !== NO_NODE ? seg.expansionOf(secondary) : NO_EXPANSION;
    if (e2 !== NO_EXPANSION) return { blameNode: secondary, expId: e2 };
    const e3 = tertiary !== NO_NODE ? seg.expansionOf(tertiary) : NO_EXPANSION;
    if (e3 !== NO_EXPANSION) return { blameNode: tertiary, expId: e3 };
    return { blameNode: primary, expId: NO_EXPANSION };
  };

  // ---- operands of a parent the macro did not write (F58) ----
  // `replaceNode` marks only the replaced node, so its parent keeps the type the checker gave it: these judge what a macro put into a parent whose
  // own type follows from its operands. An operand the user wrote is not judged, also when a macro quotes it: the checker may give a narrowed read
  // another type than the place admits (`unknown` after a deleted key). Members and elements (`x.p`, `x[i]`) are not judged: the checker may have
  // narrowed their own type, which the receiver does not show.

  const entryOf = (tid: LocalTypeId): TypeEntry<LocalTypeId> | undefined => typeTable.getType(TypeTable.unwrapLocalType(typeTable, tid));

  /**
   * The type a `return` of a function must give, and for an async function the class its result is wrapped in (the declared type is
   * `Promise<T>`, or `AsyncGenerator<Y, R>`). NO_TYPE: the declared type does not say (`Iterable<Y>`).
   */
  const returnedValue = (fnTypeId: LocalTypeId, async: boolean, generator: boolean): { readonly retType: LocalTypeId; readonly promise: TypeEntry<LocalTypeId> | undefined } => {
    const declared = extractDeclaredReturnType(typeTable, fnTypeId);
    if (!async && !generator) return { retType: declared, promise: undefined };
    const wrapper = entryOf(declared);
    const args = wrapper?.tag === TY_CLASS || wrapper?.tag === TY_IFACE ? wrapper.typeArgs : [];
    return { retType: args[generator ? 1 : 0] ?? NO_TYPE, promise: async ? wrapper : undefined };
  };
  let enclosingPromise: TypeEntry<LocalTypeId> | undefined;

  /** Whether a returned value gives `expected`; in an async function (`promise`) what it resolves to counts. */
  const returnFits = (valueTy: LocalTypeId, expected: LocalTypeId, promise: TypeEntry<LocalTypeId> | undefined): boolean => {
    if (expected === NO_TYPE || checkLocalSubtype(valueTy, expected, typeTable)) return true;
    if (promise === undefined) return false;
    const e = entryOf(valueTy);
    if (e?.tag === TY_UNION) return e.members.every((m) => returnFits(m, expected, promise));
    let structure: TypeEntry<LocalTypeId> | undefined = e;
    if (e?.tag === TY_CLASS || e?.tag === TY_IFACE) {
      if ((promise.tag === TY_CLASS || promise.tag === TY_IFACE) && e.def === promise.def) return returnFits(e.typeArgs[0] ?? NO_TYPE, expected, promise);
      const body = opts.typeCtx?.expandNominalStructure?.(e.def, e.typeArgs);
      if (body === undefined) return true; // a declaration the program did not load: nothing is known about it
      structure = entryOf(body);
    }
    // Another thenable: what it resolves to follows from the signature of its `then`, which is not judged here.
    return structure?.tag === TY_OBJECT && structure.members.some((m) => m.name === "then");
  };

  /** The value of `child` (or its part `partTy`) goes into something of type `expected`. */
  const checkOperand = (child: NodeId, expected: LocalTypeId, partTy = seg.typeOf(child)): void => {
    const expId = seg.expansionOf(child);
    if (expId === NO_EXPANSION || partTy === NO_TYPE || expected === NO_TYPE) return;
    if (checkLocalSubtype(partTy, expected, typeTable)) return;
    recordSubtypeMismatch(child, expId, "operand", partTy, expected, `Operand t${partTy} is not valid where the surrounding expression needs t${expected}`);
  };

  /** A number (bigint) result takes only number (bigint) operands; a `+` that makes a string needs one string operand. */
  const checkArithmetic = (id: NodeId, isAdd: boolean, left: NodeId, right: NodeId): void => {
    const result = seg.typeOf(id);
    const tag = entryOf(result)?.tag;
    const operands = [left, right].filter((n) => seg.typeOf(n) !== NO_TYPE && entryOf(seg.typeOf(n))?.tag !== TY_TPARAM);
    if (tag === TY_NUMBER || tag === TY_BIGINT) for (const n of operands) checkOperand(n, result);
    else if (tag === TY_STRING && isAdd && operands.length === 2 && !operands.some((n) => checkLocalSubtype(seg.typeOf(n), result, typeTable))) {
      checkOperand(seg.expansionOf(right) !== NO_EXPANSION ? right : left, result);
    }
  };

  /** `a && b`, `a || b`, `a ?? b`: a side that can be the value has to fit the result. */
  const checkLogical = (id: NodeId, op: number, left: NodeId, right: NodeId): void => {
    const result = seg.typeOf(id);
    const leftTy = seg.typeOf(left);
    const leftEntry = entryOf(leftTy);
    let reachesRight = false; // the checker leaves the right side out of the result when the left one always decides
    for (const part of leftEntry?.tag === TY_UNION ? leftEntry.members : [leftTy]) {
      const e = entryOf(part);
      if (e === undefined) return;
      const nullish = e.tag === TY_UNDEFINED || e.tag === TY_NULL || e.tag === TY_VOID;
      const object = OBJECT_TAGS.includes(e.tag);
      const scalar = e.tag === TY_NUMBER || e.tag === TY_STRING || e.tag === TY_BIGINT;
      reachesRight ||= op === LOP_AND ? !(nullish || (e.tag === TY_LIT && isFalsy(e.lit)))
        : op === LOP_NULLISH ? !(object || scalar || e.tag === TY_LIT || e.tag === TY_BOOLEAN)
        : !(object || (e.tag === TY_LIT && !isFalsy(e.lit)));
      // `&&` yields its left side only when falsy; the other parts (nullish, boolean, literal, type parameter) may be narrowed away
      if (op !== LOP_AND && (object || scalar)) checkOperand(left, result, part);
    }
    if (reachesRight) checkOperand(right, result);
  };

  /** `-x`, `~x`, `+x`: a bigint stays a bigint, every other value becomes a number. */
  const checkSign = (id: NodeId, operand: NodeId): void => {
    const result = seg.typeOf(id);
    const tag = entryOf(result)?.tag;
    const e = entryOf(seg.typeOf(operand));
    const isBig = e?.tag === TY_BIGINT || (e?.tag === TY_LIT && e.lit.kind === LIT_BIGINT);
    if (tag === TY_BIGINT || (tag === TY_NUMBER && isBig)) checkOperand(operand, result);
  };

  const admitsSlotVal = (vTy: LocalTypeId, expTy: LocalTypeId, opt: boolean): boolean => {
    if (checkLocalSubtype(vTy, expTy, typeTable)) return true;
    if (!opt) return false;
    const ve = entryOf(vTy);
    if (ve?.tag === TY_UNDEFINED) return true;
    if (ve?.tag === TY_UNION) return ve.members.every((arm) => entryOf(arm)?.tag === TY_UNDEFINED || checkLocalSubtype(arm, expTy, typeTable));
    return false;
  };

  const checkCallSignatureMatch = (callId: NodeId, calleeId: ExprId, isOptCall: boolean, isNew = false): void => {
    const calleeExp = seg.expansionOf(calleeId);
    const argc = readCallArgCount(seg, callId);
    let anyArgMacro = calleeExp !== NO_EXPANSION;
    for (let i = 0; !anyArgMacro && i < argc; i++) {
      const argId = readCallArgAt(seg, callId, i);
      if (argId !== NO_NODE && seg.expansionOf(argId) !== NO_EXPANSION) anyArgMacro = true;
    }
    if (!anyArgMacro && !verifyFull) return;

    const calleeTypeId = seg.typeOf(calleeId);
    if (calleeTypeId === NO_TYPE) return;
    const calleeEntry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, calleeTypeId));
    // `new f(...)` is checked against the construct signatures of the callee
    const calleeSigs: readonly FuncSig<LocalTypeId>[] | undefined = isNew
      ? calleeEntry?.tag === TY_OBJECT && calleeEntry.constructSignatures.length > 0 ? calleeEntry.constructSignatures : undefined
      : calleeEntry?.tag === TY_FUNC
        ? calleeEntry.signatures
        : calleeEntry?.tag === TY_OBJECT && calleeEntry.callSignatures.length > 0
          ? calleeEntry.callSignatures
          : undefined;
    if (calleeSigs === undefined) {
      if (calleeEntry !== undefined && NEVER_CALLABLE.includes(calleeEntry.tag)) {
        const blame = pickMacroBlame(callId, calleeId);
        recordSubtypeMismatch(blame.blameNode, blame.expId, "call-callee", calleeTypeId, NO_TYPE, `A value of type t${calleeTypeId} cannot be called`);
      }
      return;
    }

    const argNodes: ExprId[] = [];
    const argTypes: LocalTypeId[] = [];
    let spread = false; // the arguments before a spread keep their parameters; from there on the count is unknown
    for (let i = 0; i < argc && !spread; i++) {
      const aNode = readCallArgAt(seg, callId, i);
      spread = seg.kindOf(aNode) === TK_SPREAD;
      if (spread) break;
      argNodes.push(aNode);
      argTypes.push(seg.typeOf(aNode));
    }

    const targc = readCallTypeArgCount(seg, callId);
    const explicitTargs: LocalTypeId[] = [];
    for (let j = 0; j < targc; j++) explicitTargs.push(readCallTypeArgAt(seg, callId, j));
    const callResultType = seg.typeOf(callId);

    let firstFailure: {
      readonly blameNode: NodeId; readonly expId: ExpansionId; readonly kind: SubtypeDivergenceKind;
      readonly subTid: LocalTypeId; readonly supTid: LocalTypeId; readonly detail: string;
    } | undefined;
    let undecided = false; // an overload that could not be judged may be the one that fits

    for (let sIdx = 0; sIdx < calleeSigs.length; sIdx++) {
      const sig: FuncSig<LocalTypeId> = calleeSigs[sIdx]!;
      if (spread && sig.typeParams.length > 0) return; // the spread's elements take part in inference
      let activeTable = typeTable;
      let instParams = sig.params;
      let instReturn = sig.returnType;

      if (sig.typeParams.length > 0) {
        // Which class extends which is known only to the program's context, which reads its own table: a caller that gives
        // one gives a table to work in. Without it, instantiate in a copy.
        if (scratchTable === undefined) scratchTable = opts.typeCtx !== undefined ? typeTable : typeTable.clone();
        activeTable = scratchTable;
        const byId = new Map<LocalTypeId, LocalTypeId>();
        const byKey = new Map<string, LocalTypeId>();

        if (explicitTargs.length === 0) {
          const tpIds = new Set<LocalTypeId>();
          const tpKeys = new Set<string>();
          for (const tp of sig.typeParams) {
            if (tp.paramId !== NO_TYPE) {
              tpIds.add(tp.paramId);
              const tpe = activeTable.getType(tp.paramId);
              if (tpe?.tag === TY_TPARAM) tpKeys.add(`${tpe.owner}#${tpe.index}`);
            }
          }
          const rawExpanded = expandCallSignatureParams(activeTable, sig.params);
          for (let i = 0; i < argTypes.length; i++) {
            const pTy = i < rawExpanded.fixed.length ? rawExpanded.fixed[i]!.type : rawExpanded.restElem;
            if (pTy !== undefined) inferTypeArgs(activeTable, pTy, argTypes[i]!, tpIds, tpKeys, byId, byKey);
          }
          if (callResultType !== NO_TYPE && !isOptCall) {
            inferTypeArgs(activeTable, sig.returnType, callResultType, tpIds, tpKeys, byId, byKey);
          }
        }
        if (!bindTypeArguments(activeTable, sig.typeParams, explicitTargs, byId, byKey, anyArgMacro && explicitTargs.length === 0)) {
          // Without explicit arguments on non-macro code the inference above found too little to judge the call; a macro call must always bind.
          undecided ||= !anyArgMacro && explicitTargs.length === 0;
          if ((explicitTargs.length > 0 || anyArgMacro) && firstFailure === undefined) {
            const blame = pickMacroBlame(callId, calleeId);
            firstFailure = {
              blameNode: blame.blameNode, expId: blame.expId, kind: "call-arity",
              subTid: calleeTypeId, supTid: callResultType,
              detail: explicitTargs.length > 0
                ? `Call type argument count ${explicitTargs.length} does not match the signature's ${sig.typeParams.length} type parameter(s)`
                : `Could not bind ${sig.typeParams.length} type parameter(s) for call`,
            };
          }
          continue;
        }

        let constraintFailed = false;
        for (const tp of sig.typeParams) {
          if (tp.constraint !== NO_TYPE && tp.paramId !== NO_TYPE) {
            const actualTp = byId.get(tp.paramId);
            if (actualTp !== undefined) {
              const instConstraint = substituteLocalType(activeTable, tp.constraint, byId, byKey);
              if (!checkLocalSubtype(actualTp, instConstraint, activeTable)) {
                constraintFailed = true;
                if (firstFailure === undefined) {
                  const blame = pickMacroBlame(callId, calleeId);
                  firstFailure = {
                    blameNode: blame.blameNode, expId: blame.expId, kind: "call-arg",
                    subTid: actualTp, supTid: instConstraint,
                    detail: `Type argument t${actualTp} does not satisfy constraint t${instConstraint}`,
                  };
                }
                break;
              }
            }
          }
        }
        if (constraintFailed) continue;

        instParams = sig.params.map((p) => ({
          name: p.name, type: substituteLocalType(activeTable, p.type, byId, byKey), optional: p.optional, rest: p.rest,
        }));
        instReturn = substituteLocalType(activeTable, sig.returnType, byId, byKey);
      }

      const slots = expandCallSignatureParams(activeTable, instParams);
      let minRequired = 0;
      for (let i = 0; i < slots.fixed.length; i++) {
        if (!slots.fixed[i]!.optional) minRequired = i + 1;
      }

      if ((!spread && argc < minRequired) || (slots.restElem === undefined && argTypes.length > slots.fixed.length)) {
        if (firstFailure === undefined) {
          const blame = pickMacroBlame(callId, calleeId);
          firstFailure = {
            blameNode: blame.blameNode, expId: blame.expId, kind: "call-arity",
            subTid: calleeTypeId, supTid: callResultType,
            detail: `Call argument count ${argc} does not match signature [${minRequired}..${slots.restElem === undefined ? slots.fixed.length : "inf"}]`,
          };
        }
        continue;
      }

      let argsOk = true;
      for (let i = 0; i < argTypes.length; i++) {
        const argTid = argTypes[i]!;
        const argNode = argNodes[i]!;
        const isOpt = i < slots.fixed.length ? slots.fixed[i]!.optional : false;
        const expectedParamTid = i < slots.fixed.length ? slots.fixed[i]!.type : slots.restElem!;
        const argEntry = activeTable.getType(TypeTable.unwrapLocalType(activeTable, argTid));
        if (!(isOpt && argEntry?.tag === TY_UNDEFINED) && !checkLocalSubtype(argTid, expectedParamTid, activeTable)) {
          argsOk = false;
          if (firstFailure === undefined) {
            const blame = pickMacroBlame(callId, argNode, calleeId);
            firstFailure = {
              blameNode: blame.blameNode, expId: blame.expId, kind: "call-arg",
              subTid: argTid, supTid: expectedParamTid,
              detail: `Call argument #${i} of type t${argTid} is not assignable to parameter type t${expectedParamTid}`,
            };
          }
          break;
        }
      }
      if (!argsOk) continue;

      if (callResultType !== NO_TYPE && instReturn !== NO_TYPE && !checkLocalSubtype(instReturn, callResultType, activeTable)) {
        if (firstFailure === undefined) {
          const blame = pickMacroBlame(callId, calleeId);
          firstFailure = {
            blameNode: blame.blameNode, expId: blame.expId, kind: "call-return",
            subTid: instReturn, supTid: callResultType,
            detail: `Call signature return type t${instReturn} is not assignable to node result type t${callResultType}`,
          };
        }
        continue;
      }
      return;
    }

    if (firstFailure !== undefined && !undecided) {
      recordSubtypeMismatch(
        firstFailure.blameNode, firstFailure.expId, firstFailure.kind,
        firstFailure.subTid, firstFailure.supTid, firstFailure.detail,
      );
    }
  };

  const checkNodeCategory = (childId: NodeId, expectedMask: number, parentId: NodeId, slotDesc: string): boolean => {
    const idx = childId as number;
    if (idx <= 0 || idx >= seg.nodeCount) {
      emitDiag(TSS0013, parentId, `Child node #${idx} in ${slotDesc} is out of bounds [1..${seg.nodeCount - 1}]`);
      return false;
    }
    const rawK = unpackKind(seg.nodes[idx << 2]!);
    if (!isValidNodeKind(rawK)) {
      emitDiag(TSS0013, parentId, `Child node #${idx} in ${slotDesc} is freed or invalid kind (${rawK})`);
      return false;
    }
    const cat = schemaOf(rawK).category;
    if ((cat & expectedMask) === 0) {
      const exp = seg.expansionOf(childId) !== NO_EXPANSION ? seg.expansionOf(childId) : seg.expansionOf(parentId);
      emitDiag(TSS0013, childId, `Node #${idx} (${schemaOf(rawK).name}, cat=${cat}) is illegal in ${slotDesc}`, exp);
      return false;
    }
    return true;
  };

  const visitTirNode = (
    id: NodeId,
    expectedCatMask: number,
    parentOwner: number,
    slotDesc: string,
    activeBinds: ReadonlySet<number>,
    jumpStack: readonly JumpTarget[],
    enclosingReturnType: LocalTypeId,
    inFunction: boolean,
  ): void => {
    const idx = id as number;
    if (idx <= 0 || idx >= seg.nodeCount) {
      emitDiag(TSS0013, parentOwner > 0 ? asNodeId(parentOwner) : NO_NODE, `Node #${idx} (${slotDesc}) out of bounds`);
      return;
    }
    if (visitState[idx] === 1) { emitDiag(TSS0013, id, `Cycle detected in TIR tree at node #${idx}`); return; }
    if (ownerSlot[idx] !== 0) {
      emitDiag(TSS0013, id, `Non-null child node #${idx} is illegally shared between owners ${ownerSlot[idx]} and ${parentOwner}`);
      return;
    }

    const rawKind = unpackKind(seg.nodes[idx << 2]!);
    if (!isValidNodeKind(rawKind)) {
      emitDiag(TSS0013, parentOwner > 0 ? asNodeId(parentOwner) : NO_NODE, `Reachable node #${idx} has invalid kind ${rawKind}`);
      return;
    }
    const kind: NodeKind = rawKind;
    const entry = schemaOf(kind);
    const expId = seg.expansionOf(id);

    if ((entry.stageMask & ALLOW_TIR) === 0) {
      emitDiag(TSS0013, id, `HIR-only node ${entry.name} (#${idx}) is forbidden in TIR stage`);
      return;
    }
    if (kind === HK_LIT_UNDEF && seg.typeOf(id) === NO_TYPE) {
      emitDiag(TSS0014, id, `Macro moved node #${idx} out of ${slotDesc} and left nothing in its place`, expId, true);
    }
    // A macro never writes a class node; the one exception is the editor's literal class (TirEditor.object with accessors,
    // DECL_FLAG_LITERAL), the same shape the checker writes for an object literal with accessors.
    if (expId !== NO_EXPANSION && ((kind === TK_CLASS_DECL && !literalClassNodes.has(idx)) || kind === TK_CLASS_EXPR)) {
      emitDiag(TSS0014, id, `Typed macro (expansion=${expId}) is forbidden from creating ${entry.name}`, expId, true);
    }
    if ((entry.category & expectedCatMask) === 0) {
      const pExp = parentOwner > 0 ? seg.expansionOf(asNodeId(parentOwner)) : NO_EXPANSION;
      emitDiag(TSS0013, id, `Node #${idx} (${entry.name}) does not match expected category in ${slotDesc}`, expId !== NO_EXPANSION ? expId : pExp);
    }
    if (!checkShapeExtraBounds(seg, id, kind)) {
      emitDiag(TSS0013, id, `Node #${idx} (${entry.name}) has out-of-bounds extra slice/slots`);
      return;
    }

    ownerSlot[idx] = parentOwner;
    visitState[idx] = 1;
    const recur = (child: NodeId, mask: number, desc: string): void =>
      visitTirNode(child, mask, idx, desc, activeBinds, jumpStack, enclosingReturnType, inFunction);
    const recurPat = recur;

    try {
      const nodeTid = seg.typeOf(id);
      if (entry.category === CAT_EXPR || nodeTid !== NO_TYPE) checkTirTypeAt(nodeTid, id, entry.name);

      const a = seg.slotA(id);
      const b = seg.slotB(id);
      const flags = seg.flagsOf(id);

      switch (kind) {
        case TK_NO_SUB_TEMPLATE:
        case TK_REGEX:
          if (!isValidStr(seg, a) || !isValidStr(seg, b)) emitDiag(TSS0015, id, `${entry.name} invalid StrId (${a}, ${b})`);
          break;
        case TK_IDENT: {
          if (!isValidBind(seg, a)) {
            emitDiag(TSS0015, id, `TK_IDENT references out-of-bounds BindingId ${a}`);
          } else {
            const bindRec = seg.getBind(asBindingId(a));
            const bKind = bindRec.kindAndFlags & 0xff;
            if (bKind === BIND_PARAM) {
              if (!activeBinds.has(a)) emitDiag(TSS0015, id, `Parameter binding b${a} ("${bindRec.name}") referenced outside ${inFunction ? "its function" : "function"}`);
            } else if (
              (bKind === BIND_LET || bKind === BIND_CONST || bKind === BIND_TEMP || bKind === BIND_CATCH) &&
              !globalVisibleBinds.has(a) && !activeBinds.has(a)
            ) {
              emitDiag(TSS0015, id, `Unclosed local binding b${a} ("${bindRec.name}") referenced outside lexical scope`);
            }
            // A read before initialization is not rejected here; t6-closures proves the binding initialized
            // or flags the read for a runtime TDZ check (FLAG_TDZ_CHECK).
          }
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `TK_IDENT invalid name StrId ${b}`);
          break;
        }
        case TK_PRIVATE_NAME:
        case TK_SUPER_PROP:
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `${entry.name} invalid StrId ${b}`);
          if (a !== 0) recur(asNodeId(a), CAT_EXPR, `${entry.name}.receiver`);
          break;
        case HK_PROP:
        case TK_OPT_PROP:
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `${entry.name} invalid prop StrId ${b}`);
          recur(asNodeId(a), CAT_EXPR, `${entry.name}.object`);
          break;
        case HK_ELEM:
        case TK_OPT_ELEM:
          recur(asNodeId(a), CAT_EXPR, `${entry.name}.object`);
          recur(asNodeId(b), CAT_EXPR, `${entry.name}.index`);
          break;
        case TK_DELETE: case TK_OPT_CHAIN: case TK_SPREAD: case HK_AWAIT:
          recur(asNodeId(a), CAT_EXPR, `${entry.name}.operand`);
          break;
        case TK_DYNAMIC_IMPORT:
          if (b !== 0 && !isValidDef(seg, b)) emitDiag(TSS0015, id, `TK_DYNAMIC_IMPORT invalid DefRef ${b}`);
          recur(asNodeId(a), CAT_EXPR, "TK_DYNAMIC_IMPORT.spec");
          break;
        case TK_TYPE_ASSERT: {
          if (b < ASSERT_AS || b > ASSERT_SATISFIES) emitDiag(TSS0013, id, `TK_TYPE_ASSERT invalid kind ${b}`);
          const expr = asNodeId(a);
          recur(expr, CAT_EXPR, "TK_TYPE_ASSERT.expr");
          if (b === ASSERT_SATISFIES && nodeTid !== NO_TYPE) {
            const exprTy = seg.typeOf(expr);
            const blame = pickMacroBlame(id, expr);
            if ((blame.expId !== NO_EXPANSION || verifyFull) && exprTy !== NO_TYPE && !checkLocalSubtype(exprTy, nodeTid, typeTable)) {
              recordSubtypeMismatch(blame.blameNode, blame.expId, "operand", exprTy, nodeTid, `Operand t${exprTy} does not satisfy t${nodeTid}`);
            }
          }
          break;
        }
        case TK_UPDATE: {
          if (b !== UPD_INC && b !== UPD_DEC) emitDiag(TSS0013, id, `TK_UPDATE invalid UpdateOp ${b}`);
          const target = asNodeId(a);
          if (checkNodeCategory(target, CAT_EXPR, id, "TK_UPDATE.target")) {
            const tk = seg.kindOf(target);
            if (tk === NK_NONE || !isSimpleTirLValueKind(tk)) emitDiag(TSS0013, id, "TK_UPDATE operand must be a valid simple lvalue");
            checkOperand(target, nodeTid);
            recur(target, CAT_EXPR, "TK_UPDATE.target");
          }
          break;
        }
        case TK_ASSIGN: {
          const lhs = asNodeId(a);
          const rhs = asNodeId(b);
          const isPlain = flags === AOP_ASSIGN;
          const lhsCats = isPlain ? (CAT_EXPR | CAT_PAT) : CAT_EXPR;
          if (checkNodeCategory(lhs, lhsCats, id, "TK_ASSIGN.lhs")) {
            const lk = seg.kindOf(lhs);
            const lvalueOk = isPlain ? checkTargetTree(seg, lhs, true) : (lk !== NK_NONE && isSimpleTirLValueKind(lk));
            if (!lvalueOk) emitDiag(TSS0013, id, `Invalid assignment left-hand side (${lk === NK_NONE ? "NK_NONE" : schemaOf(lk).name})`);
            recur(lhs, lhsCats, "TK_ASSIGN.lhs");
          }
          recur(rhs, CAT_EXPR, "TK_ASSIGN.rhs");
          if (!isPlain) {
            // the target's node type is the declared one, wider than what is read; so a `+=` that makes a string is not judged
            const compound = entryOf(nodeTid)?.tag;
            if (compound === TY_NUMBER || compound === TY_BIGINT) checkOperand(rhs, nodeTid);
            // every other arithmetic operator takes numbers (bigints) only, whatever the node says it gives
            if (flags >= AOP_SUB && flags <= AOP_USHR) for (const side of [lhs, rhs]) checkOperand(side, nodeTid);
          }
          if (isPlain && lhs !== NO_NODE && rhs !== NO_NODE) {
            const lk = seg.kindOf(lhs);
            const rhsTy = seg.typeOf(rhs);
            let lhsTy: LocalTypeId = NO_TYPE;
            if (lk !== NK_NONE && isSimpleTirLValueKind(lk)) {
              lhsTy = resolveLValueStorageType(lhs);
              const blame = pickMacroBlame(id, rhs, lhs);
              if ((blame.expId !== NO_EXPANSION || verifyFull) && lhsTy !== NO_TYPE && rhsTy !== NO_TYPE && !checkLocalSubtype(rhsTy, lhsTy, typeTable)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "assign", rhsTy, lhsTy, `Assigned value t${rhsTy} is not assignable to lvalue t${lhsTy}`);
              }
            }
            if (nodeTid !== NO_TYPE && rhsTy !== NO_TYPE && (lhsTy === NO_TYPE || !checkLocalSubtype(lhsTy, nodeTid, typeTable))) {
              const resBlame = pickMacroBlame(id, rhs);
              if ((resBlame.expId !== NO_EXPANSION || verifyFull) && !checkLocalSubtype(rhsTy, nodeTid, typeTable)) {
                recordSubtypeMismatch(resBlame.blameNode, resBlame.expId, "assign", rhsTy, nodeTid, `Assigned value t${rhsTy} is not assignable to assignment result t${nodeTid}`);
              }
            }
          }
          break;
        }
        case TK_ASSIGN_LOGICAL: {
          if (flags < LOP_AND || flags > LOP_NULLISH) emitDiag(TSS0013, id, `TK_ASSIGN_LOGICAL invalid LOp ${flags}`);
          const lhs = asNodeId(a);
          const rhs = asNodeId(b);
          if (checkNodeCategory(lhs, CAT_EXPR, id, "TK_ASSIGN_LOGICAL.lhs")) {
            const lk = seg.kindOf(lhs);
            if (lk === NK_NONE || !isSimpleTirLValueKind(lk)) emitDiag(TSS0013, id, "TK_ASSIGN_LOGICAL lhs must be a simple lvalue");
            recur(lhs, CAT_EXPR, "TK_ASSIGN_LOGICAL.lhs");
          }
          recur(rhs, CAT_EXPR, "TK_ASSIGN_LOGICAL.rhs");
          if (lhs !== NO_NODE && rhs !== NO_NODE) {
            const lhsTy = resolveLValueStorageType(lhs);
            const rhsTy = seg.typeOf(rhs);
            const blame = pickMacroBlame(id, rhs, lhs);
            if ((blame.expId !== NO_EXPANSION || verifyFull) && lhsTy !== NO_TYPE && rhsTy !== NO_TYPE && !checkLocalSubtype(rhsTy, lhsTy, typeTable)) {
              recordSubtypeMismatch(blame.blameNode, blame.expId, "assign", rhsTy, lhsTy, `Logical-assigned value t${rhsTy} is not assignable to lvalue t${lhsTy}`);
            }
          }
          break;
        }
        case HK_SEQ:
          recur(asNodeId(a), CAT_EXPR, "HK_SEQ.first");
          recur(asNodeId(b), CAT_EXPR, "HK_SEQ.second");
          checkOperand(asNodeId(b), nodeTid);
          break;
        case HK_COND: {
          const condId = id as NodeOf<typeof HK_COND>;
          const thenNode = readCondThen(seg, condId);
          const elseNode = readCondElse(seg, condId);
          recur(asNodeId(a), CAT_EXPR, "HK_COND.test");
          recur(thenNode, CAT_EXPR, "HK_COND.then");
          recur(elseNode, CAT_EXPR, "HK_COND.else");
          if (nodeTid !== NO_TYPE) {
            for (const branch of [thenNode, elseNode]) {
              const brTy = seg.typeOf(branch);
              const blame = pickMacroBlame(id, branch);
              if ((blame.expId !== NO_EXPANSION || verifyFull) && brTy !== NO_TYPE && !checkLocalSubtype(brTy, nodeTid, typeTable)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "cond-branch", brTy, nodeTid, `Conditional branch t${brTy} is not assignable to result t${nodeTid}`);
              }
            }
          }
          break;
        }
        case TK_TEMPLATE:
        case HK_ARRAY_LIT: {
          const len = readSliceLen(seg, id);
          for (let i = 0; i < len; i++) recur(readSliceAt(seg, id, i), CAT_EXPR, `${entry.name}[${i}]`);
          const array = kind === HK_ARRAY_LIT ? entryOf(nodeTid) : undefined;
          if (array?.tag === TY_ARRAY && array.elem !== NO_TYPE && (expId !== NO_EXPANSION || PLAIN_ELEMENTS.includes(entryOf(array.elem)?.tag ?? 0))) {
            for (let i = 0; i < len; i++) {
              const elem = readSliceAt(seg, id, i), isSp = seg.kindOf(elem) === TK_SPREAD;
              const sp = isSp ? asNodeId(seg.slotA(elem)) : elem;
              const itemTy = isSp ? (entryOf(seg.typeOf(sp))?.tag === TY_ARRAY ? (entryOf(seg.typeOf(sp)) as { elem: LocalTypeId }).elem : NO_TYPE) : seg.typeOf(elem);
              const blame = isSp ? pickMacroBlame(elem, sp, id) : pickMacroBlame(elem, id);
              if (blame.expId !== NO_EXPANSION && itemTy !== NO_TYPE && !checkLocalSubtype(itemTy, array.elem, typeTable)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "operand", itemTy, array.elem, `${isSp ? "Spread element" : "Array element"} t${itemTy} is not assignable to t${array.elem}`);
              }
            }
          } else if (array?.tag === TY_TUPLE) {
            const fixed = array.elements.filter((e) => e.kind !== TUP_REST);
            const restElem = array.elements.find((e) => e.kind === TUP_REST)?.type;
            const minReq = fixed.reduce((acc, e, idx) => (e.kind !== TUP_OPT ? idx + 1 : acc), 0);
            let hasSpread = false;
            for (let i = 0; i < len; i++) {
              const elem = readSliceAt(seg, id, i);
              if (seg.kindOf(elem) === TK_SPREAD) { hasSpread = true; break; }
              const slot = fixed[i], slotTy = slot?.type ?? restElem, elemTy = seg.typeOf(elem), blame = pickMacroBlame(elem, id);
              if (blame.expId === NO_EXPANSION) continue;
              if (slotTy === undefined) recordSubtypeMismatch(blame.blameNode, blame.expId, "operand", elemTy, nodeTid, `Tuple literal element #${i} exceeds tuple length ${fixed.length}`);
              else if (elemTy !== NO_TYPE && slotTy !== NO_TYPE && !admitsSlotVal(elemTy, slotTy, slot?.kind === TUP_OPT)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "operand", elemTy, slotTy, `Tuple element #${i} of type t${elemTy} is not assignable to t${slotTy}`);
              }
            }
            if (!hasSpread && len < minReq && expId !== NO_EXPANSION) {
              recordSubtypeMismatch(id, expId, "operand", nodeTid, nodeTid, `Tuple literal has ${len} element(s), fewer than required ${minReq}`);
            }
          }
          break;
        }
        case HK_OBJECT_LIT: {
          const len = readSliceLen(seg, id);
          for (let i = 0; i < len; i++) recur(readSliceAt(seg, id, i), CAT_OBJ_ENTRY, `HK_OBJECT_LIT[${i}]`);
          let obj = entryOf(nodeTid);
          // One with a spread is built where it stands, not by a constructor
          if (obj?.tag === TY_CLASS) {
            const { moduleKey, declPath } = splitDefKey(obj.def);
            for (const def of moduleKey === seg.moduleKey ? literalClassDecls.keys() : []) if (seg.getDecl(defRefIndex(asDefRef(def))).declPath === declPath) visitLiteralClass(def, activeBinds, inFunction);
          }
          if (obj?.tag === TY_IFACE) {
            const exp = opts.typeCtx?.expandNominalStructure?.(obj.def, obj.typeArgs);
            obj = exp !== undefined ? entryOf(exp) : undefined;
          }
          if (obj?.tag === TY_OBJECT) {
            for (let i = 0; i < len; i++) {
              const p = readSliceAt(seg, id, i), pk = seg.kindOf(p);
              if ((pk !== HK_OBJ_PROP && pk !== TK_OBJ_SHORTHAND && pk !== TK_OBJ_METHOD) || !isValidStr(seg, seg.slotB(p))) continue;
              const name = seg.strings.get(asStrId(seg.slotB(p))), val = asNodeId(seg.slotA(p)), valTy = seg.typeOf(val);
              const mem = obj.members.find((m) => m.sym === 0 && m.name === name);
              const expTy = mem !== undefined ? mem.type : obj.stringIndex?.valueType ?? NO_TYPE;
              const blame = pickMacroBlame(val, p, id);
              if (blame.expId !== NO_EXPANSION && expTy !== NO_TYPE && valTy !== NO_TYPE && !admitsSlotVal(valTy, expTy, mem !== undefined && (mem.flags & MEM_OPTIONAL) !== 0)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "operand", valTy, expTy, `Object property "${name}" value t${valTy} is not assignable to t${expTy}`);
              }
            }
          }
          break;
        }
        case HK_OBJ_PROP:
        case TK_OBJ_METHOD:
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `${entry.name} invalid key StrId ${b}`);
          recur(asNodeId(a), CAT_EXPR, `${entry.name}.value`);
          // a class field: the node's type is the declared one (in an object literal it is the value's own)
          if (kind === HK_OBJ_PROP && parentOwner > 0 && (seg.is(asNodeId(parentOwner), TK_CLASS_DECL) || seg.is(asNodeId(parentOwner), TK_CLASS_EXPR))) {
            checkOperand(asNodeId(a), nodeTid);
          }
          break;
        case TK_OBJ_SHORTHAND: {
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `TK_OBJ_SHORTHAND invalid key StrId ${b}`);
          const identChild = asNodeId(a);
          if (seg.kindOf(identChild) !== TK_IDENT) emitDiag(TSS0013, id, "TK_OBJ_SHORTHAND child must be TK_IDENT");
          recur(identChild, CAT_EXPR, "TK_OBJ_SHORTHAND.ident");
          break;
        }
        case TK_OBJ_SPREAD:
          recur(asNodeId(a), CAT_EXPR, "TK_OBJ_SPREAD.expr");
          break;
        case TK_OBJ_COMPUTED:
          recur(asNodeId(a), CAT_EXPR, "TK_OBJ_COMPUTED.key");
          recur(asNodeId(b), CAT_EXPR, "TK_OBJ_COMPUTED.value");
          break;
        case TK_JSX_ELEM: {
          const factory = readCallRecvMember(seg, id);
          if (!isValidDef(seg, factory)) emitDiag(TSS0015, id, `TK_JSX_ELEM invalid jsx factory DefRef ${factory}`);
          recur(asNodeId(a), CAT_EXPR, "TK_JSX_ELEM.tag");
          const argc = readCallArgCount(seg, id);
          let inChildren = false;
          for (let i = 0; i < argc; i++) {
            const arg = readCallArgAt(seg, id, i);
            const ak = seg.kindOf(arg);
            const isAttr = ak === TK_JSX_ATTR || ak === TK_JSX_SPREAD;
            if (isAttr && inChildren) emitDiag(TSS0013, id, `TK_JSX_ELEM attribute ${i} follows a child`);
            if (!isAttr) inChildren = true;
            recur(arg, isAttr ? CAT_OBJ_ENTRY : CAT_EXPR, `TK_JSX_ELEM.${isAttr ? "attr" : "child"}[${i}]`);
          }
          const targc = readCallTypeArgCount(seg, id);
          for (let j = 0; j < targc; j++) checkTirTypeAt(readCallTypeArgAt(seg, id, j), id, `TK_JSX_ELEM.targ[${j}]`);
          break;
        }
        case TK_JSX_FRAG: {
          if (!isValidDef(seg, a)) emitDiag(TSS0015, id, `TK_JSX_FRAG invalid jsx factory DefRef ${a}`);
          const len = readHeadSliceLen(seg, id);
          for (let i = 0; i < len; i++) recur(readHeadSliceAt(seg, id, i), CAT_EXPR, `TK_JSX_FRAG.child[${i}]`);
          break;
        }
        case TK_JSX_ATTR:
          if (!isValidStr(seg, b)) emitDiag(TSS0015, id, `TK_JSX_ATTR invalid name StrId ${b}`);
          if (a !== 0) recur(asNodeId(a), CAT_EXPR, "TK_JSX_ATTR.value");
          break;
        case TK_JSX_SPREAD:
          recur(asNodeId(a), CAT_EXPR, "TK_JSX_SPREAD.expr");
          break;
        case TK_DECORATOR:
          if (!isValidDef(seg, b)) emitDiag(TSS0015, id, `TK_DECORATOR invalid member DefRef ${b}`);
          recur(asNodeId(a), CAT_EXPR, "TK_DECORATOR.expr");
          break;
        case HK_OBJ_ACCESSOR: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `HK_OBJ_ACCESSOR invalid key StrId ${a}`);
          const getter = asNodeId(readStructSlot(seg, id, 0));
          const setter = asNodeId(readStructSlot(seg, id, 1));
          if (getter === NO_NODE && setter === NO_NODE) emitDiag(TSS0013, id, "HK_OBJ_ACCESSOR requires getter or setter");
          if (getter !== NO_NODE) recur(getter, CAT_EXPR, "HK_OBJ_ACCESSOR.getter");
          if (setter !== NO_NODE) recur(setter, CAT_EXPR, "HK_OBJ_ACCESSOR.setter");
          break;
        }
        case TK_CALL: case TK_OPT_CALL: case TK_NEW: case TK_TAGGED_TEMPLATE: {
          const callee = asNodeId(a) as ExprId;
          recur(callee, CAT_EXPR, `${entry.name}.callee`);
          const argc = readCallArgCount(seg, id);
          for (let i = 0; i < argc; i++) recur(readCallArgAt(seg, id, i), CAT_EXPR, `${entry.name}.arg[${i}]`);
          const targc = readCallTypeArgCount(seg, id);
          for (let j = 0; j < targc; j++) checkTirTypeAt(readCallTypeArgAt(seg, id, j), id, `${entry.name}.targ[${j}]`);
          if (kind === TK_CALL || kind === TK_OPT_CALL || kind === TK_NEW) {
            checkCallSignatureMatch(id, callee, kind === TK_OPT_CALL, kind === TK_NEW);
          }
          if (kind === TK_NEW && seg.kindOf(callee) === TK_IDENT && isValidBind(seg, seg.slotA(callee))) visitLiteralClass(seg.getBind(asBindingId(seg.slotA(callee))).ownerOrDef, activeBinds, inFunction);
          break;
        }
        case HK_SUPER_CTOR: {
          const parentClassDef = seg.extra[b]!;
          if (parentClassDef !== 0 && !isClassDef(seg, parentClassDef)) emitDiag(TSS0015, id, `HK_SUPER_CTOR target ${parentClassDef} is not a class DefRef`);
          recur(asNodeId(a), CAT_EXPR, "HK_SUPER_CTOR.receiver");
          const argc = readCallArgCount(seg, id);
          for (let i = 0; i < argc; i++) recur(readCallArgAt(seg, id, i), CAT_EXPR, `HK_SUPER_CTOR.arg[${i}]`);
          const targc = readCallTypeArgCount(seg, id);
          for (let j = 0; j < targc; j++) checkTirTypeAt(readCallTypeArgAt(seg, id, j), id, `HK_SUPER_CTOR.targ[${j}]`);
          break;
        }
        case TK_PAT_OBJECT: {
          const len = readSliceLen(seg, id);
          for (let i = 0; i < len; i++) {
            const propPat = readSliceAt(seg, id, i);
            if (seg.kindOf(propPat) !== TK_PAT_PROP) emitDiag(TSS0013, id, `TK_PAT_OBJECT[${i}] must be TK_PAT_PROP`);
            recurPat(propPat, CAT_PAT, `TK_PAT_OBJECT[${i}]`);
          }
          break;
        }
        case TK_PAT_ARRAY: {
          const len = readSliceLen(seg, id);
          for (let i = 0; i < len; i++) recurPat(readSliceAt(seg, id, i), CAT_PAT | CAT_EXPR, `TK_PAT_ARRAY[${i}]`);
          break;
        }
        case TK_PAT_PROP: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `TK_PAT_PROP invalid key StrId ${a}`);
          const defExpr = asNodeId(readStructSlot(seg, id, 1));
          if (defExpr !== NO_NODE) recur(defExpr, CAT_EXPR, "TK_PAT_PROP.default");
          const keyExpr = asNodeId(readStructSlot(seg, id, 2));
          if (keyExpr !== NO_NODE) recur(keyExpr, CAT_EXPR, "TK_PAT_PROP.computedKey");
          recurPat(asNodeId(readStructSlot(seg, id, 0)), CAT_PAT | CAT_EXPR, "TK_PAT_PROP.target");
          break;
        }
        case TK_PAT_ELEM:
          if ((flags & FLAG_PAT_REST) !== 0 && (a === 0 || b !== 0)) emitDiag(TSS0013, id, "Rest TK_PAT_ELEM requires target and forbids default");
          if (b !== 0) recur(asNodeId(b), CAT_EXPR, "TK_PAT_ELEM.default");
          if (a !== 0) recurPat(asNodeId(a), CAT_PAT | CAT_EXPR, "TK_PAT_ELEM.target");
          break;
        case TK_PAT_ASSIGN: {
          const target = asNodeId(a);
          const defExpr = asNodeId(b);
          recur(defExpr, CAT_EXPR, "TK_PAT_ASSIGN.default");
          recurPat(target, CAT_PAT | CAT_EXPR, "TK_PAT_ASSIGN.target");
          if (seg.kindOf(target) === TK_IDENT) {
            const targetTy = resolveLValueStorageType(target);
            const defTy = seg.typeOf(defExpr);
            const blame = pickMacroBlame(id, defExpr, target);
            if ((blame.expId !== NO_EXPANSION || verifyFull) && targetTy !== NO_TYPE && defTy !== NO_TYPE && !checkLocalSubtype(defTy, targetTy, typeTable)) {
              recordSubtypeMismatch(blame.blameNode, blame.expId, "pat-default", defTy, targetTy, `Default value t${defTy} is not assignable to target t${targetTy}`);
            }
          }
          break;
        }
        case TK_ARROW_FN: case TK_FN_EXPR: case TK_FUNC_DECL: {
          if (a !== 0 && !isValidLocalDef(seg, a)) emitDiag(TSS0015, id, `${entry.name} invalid local funcDef ${a}`);
          const sliceLen = readHeadSliceLen(seg, id);
          if (sliceLen < 1) { emitDiag(TSS0013, id, `${entry.name} requires body slot`); break; }
          const bodyNode = readHeadSliceAt(seg, id, 0);
          if (a !== 0) funcDeclBodyNodes.set(a, bodyNode);

          const fnScope = new Set<number>(activeBinds);
          if (a !== 0) {
            const selfBinds = defToBinds.get(a);
            if (selfBinds !== undefined) for (const sb of selfBinds) fnScope.add(sb);
          }
          const paramBinds = new Set<number>();
          for (let i = 1; i < sliceLen; i++) {
            const pNode = readHeadSliceAt(seg, id, i);
            collectPatternBindings(seg, pNode, fnScope);
            collectPatternBindings(seg, pNode, paramBinds);
          }
          // A destructured parameter is its own parameter binding plus `let <pattern> = param` at the start of the
          // body; its leaves are in scope for later parameters' defaults (t4-desugar lowers
          // those declarations in parameter order).
          const validNode = (n: NodeId): NodeKind | typeof NK_NONE =>
            (n as number) > 0 && (n as number) < seg.nodeCount ? seg.kindOf(n) : NK_NONE;
          if (validNode(bodyNode) === HK_BLOCK) {
            const bLen = readSliceLen(seg, bodyNode);
            for (let i = 0; i < bLen; i++) {
              const st = readSliceAt(seg, bodyNode, i);
              if (validNode(st) !== TK_VAR_STMT) break;
              const tgt = asNodeId(seg.slotA(st));
              const init = asNodeId(seg.slotB(st));
              const tk = validNode(tgt);
              if (tk !== TK_PAT_OBJECT && tk !== TK_PAT_ARRAY && tk !== TK_PAT_ASSIGN) break;
              if (validNode(init) !== TK_IDENT || !paramBinds.has(seg.slotA(init))) break;
              collectPatternBindings(seg, tgt, fnScope);
            }
          }
          for (let i = 1; i < sliceLen; i++) {
            const paramNode = readHeadSliceAt(seg, id, i);
            if (!checkTargetTree(seg, paramNode, false)) {
              emitDiag(TSS0013, paramNode !== NO_NODE ? paramNode : id, `${entry.name} param[${i - 1}] is not a valid binding pattern`);
            }
            visitTirNode(paramNode, CAT_PAT | CAT_EXPR, idx, `${entry.name}.param[${i - 1}]`, fnScope, [], NO_TYPE, true);
          }

          let fnTypeId = nodeTid;
          if (fnTypeId === NO_TYPE && a !== 0 && isValidLocalDef(seg, a)) {
            fnTypeId = seg.getDecl(defRefIndex(asDefRef(a))).typeId;
          }
          const { retType, promise } = returnedValue(fnTypeId, (flags & FLAG_FN_ASYNC) !== 0, (flags & FLAG_FN_GENERATOR) !== 0);
          const outerPromise = enclosingPromise;
          enclosingPromise = promise;
          visitTirNode(bodyNode, kind === TK_ARROW_FN ? (CAT_STMT | CAT_EXPR) : CAT_STMT, idx, `${entry.name}.body`, fnScope, [], retType, true);
          enclosingPromise = outerPromise;

          if (kind === TK_ARROW_FN && bodyNode !== NO_NODE && retType !== NO_TYPE) {
            const bk = seg.kindOf(bodyNode);
            if (bk !== NK_NONE && schemaOf(bk).category === CAT_EXPR) {
              const retEntry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, retType));
              if (retEntry?.tag !== TY_VOID) {
                const bodyTy = seg.typeOf(bodyNode);
                const blame = pickMacroBlame(id, bodyNode);
                if ((blame.expId !== NO_EXPANSION || verifyFull) && bodyTy !== NO_TYPE && !returnFits(bodyTy, retType, promise)) {
                  recordSubtypeMismatch(blame.blameNode, blame.expId, "return", bodyTy, retType, `Concise arrow body t${bodyTy} is not assignable to return t${retType}`);
                }
              }
            }
          }
          break;
        }
        case TK_CLASS_DECL: case TK_CLASS_EXPR: {
          if (a !== 0 && !isValidLocalDef(seg, a)) emitDiag(TSS0015, id, `${entry.name} invalid local classDef ${a}`);
          const sliceLen = readHeadSliceLen(seg, id);
          if (sliceLen < 1) { emitDiag(TSS0013, id, `${entry.name} requires superOr0 slot`); break; }
          const superNode = readHeadSliceAt(seg, id, 0);
          if (superNode !== NO_NODE) recur(superNode, CAT_EXPR, `${entry.name}.super`);
          if (!literalClassNodes.has(idx)) visitClassMembers(id, entry.name, activeBinds, inFunction);
          break;
        }
        case HK_BLOCK: {
          if (flags !== 0 && !isValidStr(seg, flags)) emitDiag(TSS0015, id, `HK_BLOCK invalid label StrId ${flags}`);
          const len = readSliceLen(seg, id);
          const blockStmts: number[] = [];
          for (let i = 0; i < len; i++) blockStmts.push(readSliceAt(seg, id, i) as number);
          const blockScope = new Set<number>(activeBinds);
          collectDirectScopeBindings(seg, blockStmts, defToBinds, blockScope);
          const nextJump = flags !== 0 ? [...jumpStack, { labelStr: flags, allowsUnlabeledBreak: false, allowsContinue: false }] : jumpStack;
          for (let i = 0; i < len; i++) {
            visitTirNode(asNodeId(blockStmts[i]!), CAT_STMT, idx, `HK_BLOCK[${i}]`, blockScope, nextJump, enclosingReturnType, inFunction);
          }
          break;
        }
        case TK_VAR_STMT: {
          const vKind = flags & 0x7;
          if (vKind < VAR_LET || vKind > VAR_AWAIT_USING) emitDiag(TSS0013, id, `TK_VAR_STMT invalid VarDeclKind ${vKind}`);
          const target = asNodeId(a);
          const init = asNodeId(b);
          if (!checkTargetTree(seg, target, false)) {
            emitDiag(TSS0013, target !== NO_NODE ? target : id, "TK_VAR_STMT target must be a valid binding pattern");
          }
          if (init !== NO_NODE) recur(init, CAT_EXPR, "TK_VAR_STMT.init");
          visitTirNode(target, CAT_EXPR | CAT_PAT, idx, "TK_VAR_STMT.target", activeBinds, jumpStack, enclosingReturnType, inFunction);
          if (init !== NO_NODE && seg.kindOf(target) === TK_IDENT) {
            const varTy = resolveLValueStorageType(target);
            const initTy = seg.typeOf(init);
            const blame = pickMacroBlame(id, init, target);
            if ((blame.expId !== NO_EXPANSION || verifyFull) && varTy !== NO_TYPE && initTy !== NO_TYPE && !checkLocalSubtype(initTy, varTy, typeTable)) {
              recordSubtypeMismatch(blame.blameNode, blame.expId, "var-init", initTy, varTy, `Initializer t${initTy} is not assignable to variable t${varTy}`);
            }
          }
          break;
        }
        case HK_SWITCH: {
          if (flags !== 0 && !isValidStr(seg, flags)) emitDiag(TSS0015, id, `HK_SWITCH invalid label StrId ${flags}`);
          recur(asNodeId(a), CAT_EXPR, "HK_SWITCH.disc");
          const caseCount = readHeadSliceLen(seg, id);
          const switchScope = new Set<number>(activeBinds);
          for (let i = 0; i < caseCount; i++) {
            const caseId = readHeadSliceAt(seg, id, i);
            if (seg.kindOf(caseId) === HK_CASE && checkShapeExtraBounds(seg, caseId, HK_CASE)) {
              const sLen = readHeadSliceLen(seg, caseId);
              const caseStmts: number[] = [];
              for (let j = 0; j < sLen; j++) caseStmts.push(readHeadSliceAt(seg, caseId, j) as number);
              collectDirectScopeBindings(seg, caseStmts, defToBinds, switchScope);
            }
          }
          const nextJump = [...jumpStack, { labelStr: flags, allowsUnlabeledBreak: true, allowsContinue: false }];
          for (let i = 0; i < caseCount; i++) {
            const caseId = readHeadSliceAt(seg, id, i);
            if (seg.kindOf(caseId) !== HK_CASE) emitDiag(TSS0013, id, `HK_SWITCH clause [${i}] must be HK_CASE`);
            visitTirNode(caseId, CAT_CLAUSE, idx, `HK_SWITCH.case[${i}]`, switchScope, nextJump, enclosingReturnType, inFunction);
          }
          break;
        }
        case HK_CASE: {
          if (a !== 0) recur(asNodeId(a), CAT_EXPR, "HK_CASE.test");
          const len = readHeadSliceLen(seg, id);
          for (let i = 0; i < len; i++) recur(readHeadSliceAt(seg, id, i), CAT_STMT, `HK_CASE.stmt[${i}]`);
          break;
        }
        case HK_CATCH: {
          if (a !== 0 && !isValidBind(seg, a)) emitDiag(TSS0015, id, `HK_CATCH paramBind ${a} out of bounds`);
          const catchScope = new Set<number>(activeBinds);
          if (a !== 0) catchScope.add(a);
          const paramPat = asNodeId(readStructSlot(seg, id, 0));
          const bodyBlk = asNodeId(readStructSlot(seg, id, 1));
          if (paramPat !== NO_NODE) {
            collectPatternBindings(seg, paramPat, catchScope);
            visitTirNode(paramPat, CAT_PAT | CAT_EXPR, idx, "HK_CATCH.param", catchScope, jumpStack, enclosingReturnType, inFunction);
          }
          visitTirNode(bodyBlk, CAT_STMT, idx, "HK_CATCH.body", catchScope, jumpStack, enclosingReturnType, inFunction);
          break;
        }
        case TK_WHILE: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `TK_WHILE invalid label StrId ${a}`);
          recur(asNodeId(readStructSlot(seg, id, 0)), CAT_EXPR, "TK_WHILE.cond");
          const nextJump = [...jumpStack, { labelStr: a, allowsUnlabeledBreak: true, allowsContinue: true }];
          visitTirNode(asNodeId(readStructSlot(seg, id, 1)), CAT_STMT, idx, "TK_WHILE.body", activeBinds, nextJump, enclosingReturnType, inFunction);
          break;
        }
        case TK_DO_WHILE: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `TK_DO_WHILE invalid label StrId ${a}`);
          const nextJump = [...jumpStack, { labelStr: a, allowsUnlabeledBreak: true, allowsContinue: true }];
          visitTirNode(asNodeId(readStructSlot(seg, id, 0)), CAT_STMT, idx, "TK_DO_WHILE.body", activeBinds, nextJump, enclosingReturnType, inFunction);
          recur(asNodeId(readStructSlot(seg, id, 1)), CAT_EXPR, "TK_DO_WHILE.cond");
          break;
        }
        case TK_FOR: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `TK_FOR invalid label StrId ${a}`);
          const init = asNodeId(readStructSlot(seg, id, 0));
          const cond = asNodeId(readStructSlot(seg, id, 1));
          const update = asNodeId(readStructSlot(seg, id, 2));
          const body = asNodeId(readStructSlot(seg, id, 3));
          const forScope = new Set<number>(activeBinds);
          if (init !== NO_NODE && seg.kindOf(init) === TK_VAR_STMT) {
            collectPatternBindings(seg, asNodeId(seg.slotA(init)), forScope);
          }
          if (init !== NO_NODE && seg.kindOf(init) === HK_BLOCK) {
            // `for (let i = 0, j = n; ...)`: several declarations are an HK_BLOCK of TK_VAR_STMTs;
            // their bindings are in scope for the condition, the update and the body like a single declaration's
            const len = readSliceLen(seg, init);
            for (let i = 0; i < len; i++) {
              const decl = asNodeId(readSliceAt(seg, init, i));
              if (seg.kindOf(decl) !== TK_VAR_STMT) {
                emitDiag(TSS0013, decl, "TK_FOR init block must hold only TK_VAR_STMT");
                continue;
              }
              collectPatternBindings(seg, asNodeId(seg.slotA(decl)), forScope);
              visitTirNode(decl, CAT_STMT, idx, `TK_FOR.init[${i}]`, forScope, jumpStack, enclosingReturnType, inFunction);
            }
          } else if (init !== NO_NODE) {
            const ik = seg.kindOf(init);
            if (ik !== TK_VAR_STMT && (ik === NK_NONE || schemaOf(ik).category !== CAT_EXPR)) {
              emitDiag(TSS0013, init, "TK_FOR init must be TK_VAR_STMT, an HK_BLOCK of TK_VAR_STMT or an expression");
            }
            visitTirNode(init, CAT_STMT | CAT_EXPR, idx, "TK_FOR.init", forScope, jumpStack, enclosingReturnType, inFunction);
          }
          if (cond !== NO_NODE) visitTirNode(cond, CAT_EXPR, idx, "TK_FOR.cond", forScope, jumpStack, enclosingReturnType, inFunction);
          if (update !== NO_NODE) visitTirNode(update, CAT_EXPR, idx, "TK_FOR.update", forScope, jumpStack, enclosingReturnType, inFunction);
          const nextJump = [...jumpStack, { labelStr: a, allowsUnlabeledBreak: true, allowsContinue: true }];
          visitTirNode(body, CAT_STMT, idx, "TK_FOR.body", forScope, nextJump, enclosingReturnType, inFunction);
          break;
        }
        case TK_FOR_OF:
        case TK_FOR_IN: {
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `${entry.name} invalid label StrId ${a}`);
          const left = asNodeId(readStructSlot(seg, id, 0));
          const rhs = asNodeId(readStructSlot(seg, id, 1));
          const body = asNodeId(readStructSlot(seg, id, 2));
          const loopScope = new Set<number>(activeBinds);
          if (seg.kindOf(left) === TK_VAR_STMT) {
            collectPatternBindings(seg, asNodeId(seg.slotA(left)), loopScope);
          } else if (!checkTargetTree(seg, left, true)) {
            emitDiag(TSS0013, left !== NO_NODE ? left : id, `${entry.name} left must be TK_VAR_STMT or valid assignment target`);
          }
          visitTirNode(rhs, CAT_EXPR, idx, `${entry.name}.rhs`, loopScope, jumpStack, enclosingReturnType, inFunction);
          visitTirNode(left, CAT_STMT | CAT_EXPR | CAT_PAT, idx, `${entry.name}.left`, loopScope, jumpStack, enclosingReturnType, inFunction);
          const nextJump = [...jumpStack, { labelStr: a, allowsUnlabeledBreak: true, allowsContinue: true }];
          visitTirNode(body, CAT_STMT, idx, `${entry.name}.body`, loopScope, nextJump, enclosingReturnType, inFunction);
          break;
        }
        case TK_LABELED: {
          if (b <= 0 || !isValidStr(seg, b)) emitDiag(TSS0015, id, `TK_LABELED requires non-empty valid label StrId, got ${b}`);
          const innerStmt = asNodeId(a);
          const nextJump = [...jumpStack, { labelStr: b, allowsUnlabeledBreak: false, allowsContinue: unwrapsToTirLoop(seg, innerStmt) }];
          visitTirNode(innerStmt, CAT_STMT, idx, "TK_LABELED.stmt", activeBinds, nextJump, enclosingReturnType, inFunction);
          break;
        }
        case HK_BREAK:
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `HK_BREAK invalid label StrId ${a}`);
          else if (a === NO_STR && !jumpStack.some((t) => t.allowsUnlabeledBreak)) emitDiag(TSS0013, id, "Unlabeled HK_BREAK must be inside loop or HK_SWITCH");
          else if (a !== NO_STR && !jumpStack.some((t) => t.labelStr === a)) emitDiag(TSS0013, id, `Labeled HK_BREAK target "${seg.strings.get(asStrId(a))}" not found`);
          break;
        case HK_CONTINUE:
          if (!isValidStr(seg, a)) emitDiag(TSS0015, id, `HK_CONTINUE invalid label StrId ${a}`);
          else if (a === NO_STR && !jumpStack.some((t) => t.allowsContinue)) emitDiag(TSS0013, id, "Unlabeled HK_CONTINUE must be inside loop");
          else if (a !== NO_STR && !jumpStack.some((t) => t.labelStr === a && t.allowsContinue)) emitDiag(TSS0013, id, `Labeled HK_CONTINUE target "${seg.strings.get(asStrId(a))}" is not an enclosing loop label`);
          break;
        case HK_RETURN: {
          const retExpr = asNodeId(a);
          if (retExpr !== NO_NODE) recur(retExpr, CAT_EXPR, "HK_RETURN.expr");
          if (enclosingReturnType !== NO_TYPE) {
            const retEntry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, enclosingReturnType));
            if (retExpr !== NO_NODE) {
              const exprTy = seg.typeOf(retExpr);
              const blame = pickMacroBlame(id, retExpr);
              if ((blame.expId !== NO_EXPANSION || verifyFull) && exprTy !== NO_TYPE && !returnFits(exprTy, enclosingReturnType, enclosingPromise)) {
                recordSubtypeMismatch(blame.blameNode, blame.expId, "return", exprTy, enclosingReturnType, `Returned t${exprTy} is not assignable to return type t${enclosingReturnType}`);
              }
            } else if (retEntry?.tag !== TY_VOID && !localAdmitsUndefined(typeTable, enclosingReturnType) && (expId !== NO_EXPANSION || verifyFull)) {
              recordSubtypeMismatch(id, expId, "return", NO_TYPE, enclosingReturnType, `Empty return is not assignable to non-void return type t${enclosingReturnType}`);
            }
          }
          break;
        }
        default:
          verifySharedNode(seg, id, entry, a, b, flags, recur, emitDiag);
          if (kind === HK_BINARY && flags <= BOP_USHR) checkArithmetic(id, flags === BOP_ADD, asNodeId(a), asNodeId(b)); // comparisons take any two values
          else if (kind === HK_LOGICAL) checkLogical(id, flags, asNodeId(a), asNodeId(b));
          else if (kind === HK_UNARY && (b === UOP_POS || b === UOP_NEG || b === UOP_BIT_NOT)) checkSign(id, asNodeId(a));
      }
    } finally {
      visitState[idx] = 2;
    }
  };

  const moduleScope = new Set<number>(globalVisibleBinds);
  collectDirectScopeBindings(seg, seg.roots, defToBinds, moduleScope);
  for (let i = 0; i < seg.roots.length; i++) {
    visitTirNode(asNodeId(seg.roots[i]!), CAT_STMT, -1, `roots[${i}]`, moduleScope, [], NO_TYPE, false);
  }

  // A literal class that nothing constructs (should not happen): its members are checked in module scope
  for (const cls of literalClassDecls.values()) visitClassMembers(cls, "TK_CLASS_DECL", moduleScope, false);
  literalClassDecls.clear();

  for (let dIdx = 0; dIdx < seg.declCount; dIdx++) {
    const decl = seg.getDecl(dIdx);
    const body = decl.bodyNode;
    if (body === NO_NODE) continue;
    const bodyIdx = body as number;
    if (bodyIdx <= 0 || bodyIdx >= seg.nodeCount) continue;
    const localDef = makeLocalDefRef(dIdx) as number;
    if (ownerSlot[bodyIdx] !== 0) {
      const boundBody = funcDeclBodyNodes.get(localDef);
      const bk = seg.kindOf(body);
      const isMatchingDeclNode =
        (bk === TK_FUNC_DECL || bk === TK_CLASS_DECL || bk === TK_FN_EXPR || bk === TK_ARROW_FN || bk === TK_CLASS_EXPR) &&
        seg.slotA(body) === localDef;
      if (boundBody !== body && !isMatchingDeclNode) {
        emitDiag(TSS0013, body, `SEC_DECLS[${dIdx}].bodyNode #${bodyIdx} illegally aliases another AST subtree`);
      }
      continue;
    }
    const isFnLike = decl.kind === DECL_FUNC || decl.kind === DECL_METHOD || decl.kind === DECL_CTOR || decl.kind === DECL_GETTER || decl.kind === DECL_SETTER;
    const returned = returnedValue(isFnLike ? decl.typeId : NO_TYPE, (decl.flags & DECL_FLAG_ASYNC) !== 0, (decl.flags & DECL_FLAG_GENERATOR) !== 0);
    enclosingPromise = returned.promise;
    let scope = moduleScope;
    if (isFnLike) {
      scope = new Set<number>([...moduleScope, ...defToBinds.get(localDef) ?? []]);
    }
    visitTirNode(body, CAT_STMT | CAT_EXPR, -2 - dIdx, `SEC_DECLS[${dIdx}].bodyNode`, scope, [], returned.retType, isFnLike);
    enclosingPromise = undefined;
  }

  if (typeTable.hasUnfilledSlots()) {
    emitDiag(TSS0016, NO_NODE, "TypeTable contains unfilled recursive placeholder slots", NO_EXPANSION, hasAnyMacroNode);
  }
  for (let t = checkedTypeFloor + 1; t <= modelOptions.explicitTypeRange.last; t++) {
    const tid = asLocalTypeId(t);
    if (reportedBadTypes.has(tid)) continue;
    const res = typeTable.checkTypeInModel(tid, modelOptions);
    if (!res.ok) {
      reportedBadTypes.add(tid);
      emitDiag(TSS0016, NO_NODE, `SEC_TYPES row t${tid} violates TIR type model (${res.code}): ${res.reason}`, NO_EXPANSION, hasAnyMacroNode);
    }
  }

  return { ok: diagnostics.length === 0, diagnostics, divergences };
}

