import { T4PassBase } from "./t4-base.ts";
import { ensureFunctionDecl } from "../../shared/function-decl.ts";
// @typelith/compiler/fe t4-desugar first sub-pass: recursively removes all 5 destructuring pattern node kinds
// (TK_PAT_OBJECT, TK_PAT_ARRAY, TK_PAT_PROP, TK_PAT_ELEM, TK_PAT_ASSIGN)
// in (1) TK_VAR_STMT / for head declarations, (2) function/method/arrow/catch parameters, (3) destructuring assignment expressions (yield the original right value).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_BIND,
  NO_NODE,
  NO_TYPE,
  WELLKNOWN_KEY_PREFIX,
  asDefRef,
  asBindingId,
  asExprId,
  asNodeId,
  asStmtId,
  asStrId,
  type BindingId,
  type ExprId,
  type LocalTypeId,
  type NodeId,
  type StmtId,
} from "../../../hir/ids.ts";
import {
  withNodeOrigin, inferExprType,
  forEachChild,
  mapChildrenInPlace,
  readAssignOp,
  readHeadSliceAt,
  readHeadSliceLen,
  readSliceAt,
  readSliceLen,
  readStructSlot,
  type HirEditor,
  type TirNodeBuilder,
} from "../../../hir/tree/ops.ts";
import {
  AOP_ASSIGN,
  BOP_EQ,
  BOP_GE,
  FLAG_LOOP_WHILE,
  FLAG_PAT_REST,
  HK_ARRAY_LIT,
  HK_BLOCK,
  HK_BLOCK_EXPR,
  HK_CASE,
  HK_CATCH,
  HK_IF,
  HK_LET,
  HK_LOOP,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  NK_NONE,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_CLASS_DECL, TK_NEW,
  TK_DO_WHILE,
  TK_FN_EXPR,
  TK_FOR,
  TK_FOR_IN,
  FLAG_FOR_AWAIT,
  TK_FOR_OF,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_LABELED,
  TK_PAT_ARRAY,
  TK_PAT_ASSIGN,
  TK_PAT_ELEM,
  TK_PAT_OBJECT,
  TK_PAT_PROP,
  TK_UPDATE,
  TK_VAR_STMT,
  TK_WHILE,
  UOP_NOT,
  VAR_CONST,
  VAR_LET,
  type NodeKind,
  type VarDeclKind,
} from "../../../hir/schema.ts";
import {
  BIND_CATCH,
  BIND_FLAG_HAS_DEFAULT,
  BIND_FLAG_PARAM_PATTERN,
  BIND_PARAM,
  DECL_FLAG_LITERAL, defRefIndex, isLocalDefRef,
  type WorkSeg,
} from "../../../hir/tree/segment.ts";
import {
  TY_CLASS, TY_OBJECT, TY_TUPLE,
  TY_UNDEFINED,
  TY_UNION,
  TypeTable,
} from "../../../hir/types/types.ts";
import { isEffectFreeToDrop } from "../../shared/eval-order.ts";
import { iteratorCleanup, iterProtocolFor } from "./t4-iter-protocol.ts";
import { makeLangCall, type LangItemLookup } from "../t5/t5-lang.ts";
import { LANG_TDZ_GET, LANG_TDZ_HOLE } from "../t5/t5-libbind.ts";
import { collectPatternBindings } from "../../../hir/verify/verify-common.ts";
import { arrayOrTupleElemType, isStaticArrayOrTupleType, stripNullishType } from "../../shared/typemodel.ts";
import {
  emitTempIdent,
  type SynthBindInfo,
  type SynthTempCounter,
} from "./t4-ops-chain.ts";

// ---- 1. Runtime helper hooks shared by the t4 sub-passes (with dependency-free defaults) ----

export const T4_WELLKNOWN_PREFIX = WELLKNOWN_KEY_PREFIX;
export const DEFAULT_ITERATOR_KEY = `${T4_WELLKNOWN_PREFIX}iterator`;

export interface T4HelperEmitCtx {
  readonly work: WorkSeg;
  readonly typeTable: TypeTable;
  readonly ed: HirEditor;
  readonly tb: TirNodeBuilder;
}

export interface T4DesugarHelpers {
  /** Key array of `for..in` (desugarForIn in t4-loops, `@lang forInKeys`) */
  readonly langItem?: LangItemLookup | undefined;
  readonly emitSuppressedError?: ((
    ctx: T4HelperEmitCtx,
    disposeErr: ExprId,
    primaryErr: ExprId,
  ) => ExprId) | undefined;
  readonly emitObjectRest?: ((
    ctx: T4HelperEmitCtx,
    srcExpr: ExprId,
    excludedKeys: readonly string[],
    restType: LocalTypeId,
    dynamicKeys?: readonly ExprId[],
  ) => ExprId) | undefined;
}

export function isPatternKind(kind: NodeKind | typeof NK_NONE): boolean {
  return (
    kind === TK_PAT_OBJECT ||
    kind === TK_PAT_ARRAY ||
    kind === TK_PAT_PROP ||
    kind === TK_PAT_ELEM ||
    kind === TK_PAT_ASSIGN
  );
}

function stripUndefinedFromType(typeTable: TypeTable, typeId: LocalTypeId): LocalTypeId {
  if (typeId === NO_TYPE) return NO_TYPE;
  const resolved = TypeTable.unwrapLocalType(typeTable, typeId);
  const entry = typeTable.getType(resolved);
  if (entry === undefined || entry.tag !== TY_UNION) return typeId;
  const kept: LocalTypeId[] = [];
  let changed = false;
  for (let i = 0; i < entry.members.length; i++) {
    const m = entry.members[i]!;
    const me = typeTable.getType(TypeTable.unwrapLocalType(typeTable, m));
    if (me !== undefined && me.tag === TY_UNDEFINED) {
      changed = true;
    } else {
      kept.push(m);
    }
  }
  if (!changed || kept.length === 0) return typeId;
  return kept.length === 1 ? kept[0]! : typeTable.internUnion(kept);
}

function lookupObjectPropType(typeTable: TypeTable, objType: LocalTypeId, keyName: string): LocalTypeId {
  if (objType === NO_TYPE) return NO_TYPE;
  const nonNull = stripNullishType(typeTable, objType);
  const resolved = TypeTable.unwrapLocalType(typeTable, nonNull);
  const entry = typeTable.getType(resolved);
  if (entry === undefined) return NO_TYPE;
  if (entry.tag === TY_OBJECT) {
    for (let i = 0; i < entry.members.length; i++) {
      const m = entry.members[i]!;
      if (m.sym === 0 && m.name === keyName) return m.type;
    }
    if (entry.stringIndex !== undefined) return entry.stringIndex.valueType;
  }
  return NO_TYPE;
}

function inferPatternTargetType(work: WorkSeg, id: NodeId): LocalTypeId {
  if (id === NO_NODE) return NO_TYPE;
  const k = work.kindOf(id);
  if (k === TK_PAT_ASSIGN) {
    const inner = inferPatternTargetType(work, asNodeId(work.slotA(id)));
    if (inner !== NO_TYPE) return inner;
  }
  return inferExprType(work, asExprId(id));
}

type PatternBindMode =
  | { readonly kind: "decl"; readonly varKind: VarDeclKind }
  | { readonly kind: "assign" };

// ---- 2. PatternDesugarer (declarations, parameters, catch and assignment destructuring, recursive) ----

class PatternDesugarer extends T4PassBase {
  private readonly helpers: T4DesugarHelpers;
  // A stack of lexical bindings active only while descending into loop RHS expressions.
  private readonly literals = new Map<string, NodeId>();
  private readonly visitedFunctions = new Set<NodeId>();
  private readonly headTdz: BindingId[] = [];
  private readonly headTdzCounts = new Map<BindingId, number>(); // detour-ok: O(1) ref-counted lookup for active loop-head TDZ bindings

  constructor(
    work: WorkSeg,
    typeTable: TypeTable,
    counter: SynthTempCounter,
    helpers: T4DesugarHelpers,
  ) {
    super(work, typeTable, counter);
    this.helpers = helpers;
  }

  protected visitRoots(roots: NodeId[]): void {
    const work = this.work;
    // Literal classes live in the root list, but their bodies close over the
    // environment at the new/object expression, including a loop head's TDZ.
    for (const root of roots) {
      if (!work.is(root, TK_CLASS_DECL)) continue;
      const ref = asDefRef(work.slotA(root));
      if (isLocalDefRef(ref) && (work.getDecl(defRefIndex(ref)).flags & DECL_FLAG_LITERAL) !== 0)
        this.literals.set(work.resolveDefKey(ref), root);
    }
    const nextRoots: NodeId[] = [];
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i]!;
      if (r === NO_NODE) continue;
      if (work.is(r, TK_CLASS_DECL) && this.literals.get(work.resolveDefKey(asDefRef(work.slotA(r)))) === r) nextRoots.push(r);
      else this.visitStmtInto(asStmtId(r), nextRoots);
    }
    work.setRoots(nextRoots);
    for (const root of this.literals.values()) this.visitNode(root);
  }

  // ---- 2.1 Statement and generic node traversal ----

  private visitStmtList(rawStmts: readonly StmtId[]): StmtId[] {
    const out: StmtId[] = [];
    for (let i = 0; i < rawStmts.length; i++) {
      this.visitStmtInto(rawStmts[i]!, out);
    }
    return out;
  }

  private visitStmtInto(stmtId: StmtId, out: NodeId[]): void {
    const work = this.work;
    const kind = work.kindOf(stmtId);
    if (kind === NK_NONE) return;

    if (kind === TK_VAR_STMT) {
      const targetNode = asNodeId(work.slotA(stmtId));
      const rawInit = asExprId(work.slotB(stmtId));
      const varKind = (work.flagsOf(stmtId) & 0x7) as VarDeclKind;

      if (isPatternKind(work.kindOf(targetNode))) {
        const initExpr =
          rawInit !== NO_NODE
            ? this.visitExpr(rawInit)
            : withNodeOrigin(work, stmtId, () => this.ed.litUndef(this.typeTable.internUndefined()));
        const expanded: StmtId[] = [];
        withNodeOrigin(work, stmtId, () => {
          this.lowerPattern(targetNode, initExpr, { kind: "decl", varKind }, expanded);
        });
        work.freeNode(stmtId);
        for (let i = 0; i < expanded.length; i++) {
          out.push(expanded[i]!);
        }
        return;
      }

      if (rawInit !== NO_NODE) {
        work.setSlotB(stmtId, this.visitExpr(rawInit));
      }
      out.push(stmtId);
      return;
    }

    out.push(this.visitNode(stmtId));
  }

  private visitSingleStmtSlot(stmtId: StmtId): StmtId {
    if (stmtId === NO_NODE) return asStmtId(NO_NODE);
    const out: NodeId[] = [];
    this.visitStmtInto(stmtId, out);
    if (out.length === 0) {
      return withNodeOrigin(this.work, stmtId, () => this.ed.block([]));
    }
    if (out.length === 1) {
      return asStmtId(out[0]!);
    }
    return withNodeOrigin(this.work, stmtId, () => this.ed.block(out as StmtId[]));
  }

  protected visitNode(id: NodeId): NodeId {
    if (id === NO_NODE) return NO_NODE;
    const work = this.work;
    const kind = work.kindOf(id);
    if (kind === NK_NONE) return id;

    switch (kind) {
      case HK_BLOCK: {
        const len = readSliceLen(work, id);
        const raw: StmtId[] = [];
        for (let i = 0; i < len; i++) raw.push(asStmtId(readSliceAt(work, id, i)));
        const next = this.visitStmtList(raw);
        work.replaceSliceNodes(id, next);
        return id;
      }

      case HK_CASE: {
        const testExpr = asExprId(work.slotA(id));
        if (testExpr !== NO_NODE) {
          work.setSlotA(id, this.visitExpr(testExpr));
        }
        const len = readHeadSliceLen(work, id);
        const raw: StmtId[] = [];
        for (let i = 0; i < len; i++) raw.push(asStmtId(readHeadSliceAt(work, id, i)));
        const next = this.visitStmtList(raw);
        work.replaceSliceNodes(id, next);
        return id;
      }

      case HK_BLOCK_EXPR: {
        const len = readHeadSliceLen(work, id);
        const raw: StmtId[] = [];
        for (let i = 0; i < len; i++) raw.push(asStmtId(readHeadSliceAt(work, id, i)));
        const next = this.visitStmtList(raw);
        work.replaceSliceNodes(id, next);
        const resExpr = asExprId(work.slotA(id));
        if (resExpr !== NO_NODE) {
          work.setSlotA(id, this.visitExpr(resExpr));
        }
        return id;
      }

      case HK_IF: {
        work.setSlotA(id, this.visitExpr(asExprId(work.slotA(id))));
        const b = work.slotB(id);
        const thenStmt = asStmtId(work.extraAt(b));
        const elseStmt = asStmtId(work.extraAt(b + 1));
        work.writeExtraAt(b, this.visitSingleStmtSlot(thenStmt));
        if (elseStmt !== NO_NODE) {
          work.writeExtraAt(b + 1, this.visitSingleStmtSlot(elseStmt));
        }
        return id;
      }

      case TK_WHILE: {
        const b = work.slotB(id);
        work.writeExtraAt(b, this.visitExpr(asExprId(work.extraAt(b))));
        work.writeExtraAt(b + 1, this.visitSingleStmtSlot(asStmtId(work.extraAt(b + 1))));
        return id;
      }

      case TK_DO_WHILE: {
        const b = work.slotB(id);
        work.writeExtraAt(b, this.visitSingleStmtSlot(asStmtId(work.extraAt(b))));
        work.writeExtraAt(b + 1, this.visitExpr(asExprId(work.extraAt(b + 1))));
        return id;
      }

      case TK_FOR: {
        const b = work.slotB(id);
        const initId = asNodeId(work.extraAt(b));
        if (initId !== NO_NODE) {
          if (work.kindOf(initId) === TK_VAR_STMT) {
            work.writeExtraAt(b, this.visitSingleStmtSlot(asStmtId(initId)));
          } else {
            work.writeExtraAt(b, this.visitNode(initId));
          }
        }
        const condId = asExprId(work.extraAt(b + 1));
        if (condId !== NO_NODE) work.writeExtraAt(b + 1, this.visitExpr(condId));
        const updId = asExprId(work.extraAt(b + 2));
        if (updId !== NO_NODE) work.writeExtraAt(b + 2, this.visitExpr(updId));
        work.writeExtraAt(b + 3, this.visitSingleStmtSlot(asStmtId(work.extraAt(b + 3))));
        return id;
      }

      case TK_FOR_OF:
      case TK_FOR_IN:
        return this.visitForOfOrIn(id);

      case TK_LABELED: {
        work.setSlotA(id, this.visitSingleStmtSlot(asStmtId(work.slotA(id))));
        return id;
      }

      case HK_LOOP: {
        const b = work.slotB(id);
        const condId = asExprId(work.extraAt(b));
        if (condId !== NO_NODE) work.writeExtraAt(b, this.visitExpr(condId));
        const updId = asNodeId(work.extraAt(b + 1));
        if (updId !== NO_NODE) work.writeExtraAt(b + 1, this.visitNode(updId));
        work.writeExtraAt(b + 2, this.visitSingleStmtSlot(asStmtId(work.extraAt(b + 2))));
        return id;
      }

      case TK_NEW:
      case HK_OBJECT_LIT: {
        const ty = this.typeTable.getType(work.typeOf(id));
        if (ty?.tag === TY_CLASS) {
          const root = this.literals.get(ty.def);
          if (root !== undefined) {
            this.literals.delete(ty.def);
            this.visitNode(root);
          }
        }
        mapChildrenInPlace(work, id, this.visitChild);
        return id;
      }
      case TK_FUNC_DECL:
      case TK_FN_EXPR:
      case TK_ARROW_FN:
        if (this.visitedFunctions.has(id)) return id;
        this.visitedFunctions.add(id);
        return this.visitFunctionLike(id);

      case HK_CATCH:
        return this.visitCatchClause(id);

      case TK_IDENT:
        return this.hasHeadTdz(asBindingId(work.slotA(id))) ? this.uninitializedHead(id) : id;

      case TK_ASSIGN:
      case TK_ASSIGN_LOGICAL:
      case TK_UPDATE: {
        const lhs = asNodeId(work.slotA(id));
        const plain = kind === TK_ASSIGN && readAssignOp(work, work.at(id, TK_ASSIGN)) === AOP_ASSIGN;
        if (work.kindOf(lhs) === TK_IDENT && this.hasHeadTdz(asBindingId(work.slotA(lhs)))) {
          // `=` evaluates its RHS, then PutValue throws. Every other form reads the target first (t4-ops-chain expands them
          // after this pass), so nothing past that read runs.
          const type = work.typeOf(id);
          const rhs = plain ? this.visitExpr(asExprId(work.slotB(id))) : undefined;
          const fail = this.uninitializedHead(lhs, type);
          const out = rhs === undefined ? fail : withNodeOrigin(work, id, () => this.ed.seq(type, rhs, fail));
          work.freeNode(id);
          return out;
        }
        if (plain && isPatternKind(work.kindOf(lhs))) {
          return this.desugarDestructAssign(id);
        }
        mapChildrenInPlace(work, id, this.visitChild);
        return id;
      }

      default:
        mapChildrenInPlace(work, id, this.visitChild);
        return id;
    }
  }

  private visitExpr(id: ExprId): ExprId {
    return asExprId(this.visitNode(id));
  }

  // ---- 2.2 Destructuring on the left side of for-of / for-in ----

  // ForIn/OfHeadEvaluation creates a distinct environment whose bindings are never
  // initialized. A closure created here must still see the hole after the loop.
  private uninitializedHead(id: NodeId, type = this.work.typeOf(id)): ExprId {
    const { work, ed, typeTable } = this;
    const bind = work.getBind(asBindingId(work.slotA(id)));
    const lang = makeLangCall(work, typeTable, ed, this.helpers.langItem);
    const fail = withNodeOrigin(work, id, () => lang(LANG_TDZ_GET, type, [
      lang(LANG_TDZ_HOLE, typeTable.internUnknown(), []), ed.litStr(typeTable.internString(), bind.name),
    ]));
    work.freeNode(id);
    return fail;
  }

  private hasHeadTdz(bind: BindingId): boolean {
    return this.headTdz.length > 0 && this.headTdzCounts.has(bind);
  }

  /** What one step yields. `for await` over an array of promises yields the awaited type, which the target carries. */
  private headItemType(loopId: NodeId, rhs: ExprId, target: NodeId): LocalTypeId {
    const work = this.work;
    if (work.kindOf(loopId) === TK_FOR_IN) return this.typeTable.internString();
    const element = (work.flagsOf(loopId) & FLAG_FOR_AWAIT) !== 0 ? NO_TYPE
      : arrayOrTupleElemType(this.typeTable, inferExprType(work, rhs));
    return element === NO_TYPE ? work.typeOf(target) : element;
  }

  private visitForOfOrIn(loopId: NodeId): NodeId {
    const work = this.work;
    const b = work.slotB(loopId);
    const leftId = asNodeId(work.extraAt(b));
    const outerDepth = this.headTdz.length;
    // `var` is rejected by the subset (TSS1002). An assignment target introduces no binding.
    if (work.kindOf(leftId) === TK_VAR_STMT) {
      collectPatternBindings(work, asNodeId(work.slotA(leftId)), {
        add: binding => {
          const bid = asBindingId(binding);
          this.headTdz.push(bid);
          this.headTdzCounts.set(bid, (this.headTdzCounts.get(bid) ?? 0) + 1);
        },
      });
    }
    const rhsExpr = this.visitExpr(asExprId(work.extraAt(b + 1)));
    while (this.headTdz.length > outerDepth) {
      const bid = this.headTdz.pop()!;
      const c = this.headTdzCounts.get(bid)!;
      if (c <= 1) this.headTdzCounts.delete(bid);
      else this.headTdzCounts.set(bid, c - 1);
    }
    work.writeExtraAt(b + 1, rhsExpr);
    const visitedBody = this.visitSingleStmtSlot(asStmtId(work.extraAt(b + 2)));

    const leftKind = work.kindOf(leftId);
    if (leftKind === TK_VAR_STMT) {
      const targetNode = asNodeId(work.slotA(leftId));
      const varKind = (work.flagsOf(leftId) & 0x7) as VarDeclKind;
      if (isPatternKind(work.kindOf(targetNode))) {
        const itemTemp = this.newTemp("item", this.headItemType(loopId, rhsExpr, targetNode));
        const prologue: StmtId[] = [];
        withNodeOrigin(work, leftId, () => {
          this.lowerPattern(targetNode, emitTempIdent(this.tb, itemTemp), { kind: "decl", varKind }, prologue);
          const nextLeft = this.tb.varStmt(VAR_CONST, emitTempIdent(this.tb, itemTemp));
          work.writeExtraAt(b, nextLeft);
        });
        work.freeNode(leftId);
        work.writeExtraAt(b + 2, this.prependStmtsToBody(loopId, prologue, visitedBody));
        return loopId;
      }
      work.writeExtraAt(b + 2, visitedBody);
      return loopId;
    }

    // A nested loop can also write a name from an enclosing head. PutValue only
    // occurs when there is an item, so lower that write into the body prologue too.
    if (isPatternKind(leftKind) || (leftKind === TK_IDENT && this.hasHeadTdz(asBindingId(work.slotA(leftId))))) {
      const itemTemp = this.newTemp("item", this.headItemType(loopId, rhsExpr, leftId));
      const prologue: StmtId[] = [];
      withNodeOrigin(work, leftId, () => {
        this.lowerPattern(leftId, emitTempIdent(this.tb, itemTemp), { kind: "assign" }, prologue);
        const nextLeft = this.tb.varStmt(VAR_CONST, emitTempIdent(this.tb, itemTemp));
        work.writeExtraAt(b, nextLeft);
      });
      work.writeExtraAt(b + 2, this.prependStmtsToBody(loopId, prologue, visitedBody));
      return loopId;
    }

    work.writeExtraAt(b, this.visitNode(leftId));
    work.writeExtraAt(b + 2, visitedBody);
    return loopId;
  }

  private prependStmtsToBody(originId: NodeId, prefix: readonly StmtId[], bodyStmt: StmtId): StmtId {
    if (prefix.length === 0) return bodyStmt;
    const work = this.work;
    if (work.kindOf(bodyStmt) === HK_BLOCK && work.flagsOf(bodyStmt) === 0) {
      const len = readSliceLen(work, bodyStmt);
      const merged: StmtId[] = [...prefix];
      for (let i = 0; i < len; i++) {
        merged.push(asStmtId(readSliceAt(work, bodyStmt, i)));
      }
      work.replaceSliceNodes(bodyStmt, merged);
      return bodyStmt;
    }
    return withNodeOrigin(work, originId, () => this.ed.block([...prefix, bodyStmt]));
  }

  // ---- 2.3 Parameter destructuring of functions/methods/arrows and catch clauses ----

  private visitFunctionLike(fnId: NodeId): NodeId {
    const work = this.work;
    const sliceLen = readHeadSliceLen(work, fnId);
    if (sliceLen === 0) return fnId;

    const rawBody = readHeadSliceAt(work, fnId, 0);
    const rawParams: NodeId[] = [];
    for (let i = 1; i < sliceLen; i++) {
      rawParams.push(readHeadSliceAt(work, fnId, i));
    }

    const prologue: StmtId[] = [];
    const nextParams: NodeId[] = [];
    let patternCount = 0;

    for (let i = 0; i < rawParams.length; i++) {
      const paramId = rawParams[i]!;
      const pk = work.kindOf(paramId);

      // ...rest in the parameter list (TK_PAT_ELEM + FLAG_PAT_REST) is handled specially.
      if (pk === TK_PAT_ELEM && (work.flagsOf(paramId) & FLAG_PAT_REST) !== 0) {
        const innerTarget = asNodeId(work.slotA(paramId));
        const defaultOr0 = asExprId(work.slotB(paramId));
        work.freeNode(paramId);
        if (work.kindOf(innerTarget) === TK_IDENT && defaultOr0 === NO_NODE) {
          nextParams.push(innerTarget);
          continue;
        }
        const paramTy = inferPatternTargetType(work, innerTarget);
        const synthParam = this.newTemp(`p${i}`, paramTy, BIND_PARAM);
        nextParams.push(withNodeOrigin(work, innerTarget, () => emitTempIdent(this.tb, synthParam)));
        withNodeOrigin(work, innerTarget, () => {
          const valExpr =
            defaultOr0 !== NO_NODE
              ? this.applyDefaultValue(emitTempIdent(this.tb, synthParam), this.visitExpr(defaultOr0), paramTy)
              : emitTempIdent(this.tb, synthParam);
          this.lowerPattern(innerTarget, valExpr, { kind: "decl", varKind: VAR_LET }, prologue);
        });
        continue;
      }

      // `x = d` with an identifier target: x stays the parameter (same binding, same position in the binding
      // table, typed `T | undefined` by lithEmitTir) and the body starts with `x = x === undefined ? d : x`.
      // Synthesizing a fresh parameter instead would append it to SEC_BINDS behind the other parameters and leave
      // x a BIND_PARAM without a slot (t6-closures orders a declaration's parameters by its bindings).
      if (pk === TK_PAT_ASSIGN && work.kindOf(asNodeId(work.slotA(paramId))) === TK_IDENT) {
        const target = asNodeId(work.slotA(paramId));
        const bindId = asBindingId(work.slotA(target));
        if ((work.getBind(bindId).kindAndFlags & 0xff) === BIND_PARAM) {
          const defaultExpr = asExprId(work.slotB(paramId));
          const nameStr = asStrId(work.slotB(target));
          const paramTy = work.typeOf(paramId) !== NO_TYPE ? work.typeOf(paramId) : work.getBind(bindId).typeId;
          const valTy = work.typeOf(target) !== NO_TYPE ? work.typeOf(target) : paramTy;
          work.freeNode(paramId);
          nextParams.push(target);
          work.setBindFlags(bindId, work.getBind(bindId).kindAndFlags | BIND_FLAG_HAS_DEFAULT); // fn.length stops here (SEC_PARAMS)
          withNodeOrigin(work, target, () => {
            const boolTy = this.typeTable.internBoolean();
            const isUndef = this.ed.binary(boolTy, BOP_EQ, this.tb.ident(paramTy, bindId, nameStr), this.ed.litUndef(this.typeTable.internUndefined()));
            const pick = this.ed.cond(valTy, isUndef, this.visitExpr(defaultExpr), this.tb.ident(valTy, bindId, nameStr));
            prologue.push(this.ed.exprStmt(this.tb.assign(valTy, AOP_ASSIGN, this.tb.ident(valTy, bindId, nameStr), pick)));
          });
          continue;
        }
      }

      if (isPatternKind(pk)) {
        // A defaulted parameter `p = d` (TK_PAT_ASSIGN) is seen by callers with `undefined` included: its own type
        // (lithEmitTir writes it) types the synthesized parameter; the inner target's type excludes `undefined`.
        const ownTy = pk === TK_PAT_ASSIGN ? work.typeOf(paramId) : NO_TYPE;
        const paramTy = ownTy !== NO_TYPE ? ownTy : inferPatternTargetType(work, paramId);
        const synthParam = this.newTemp(`p${i}`, paramTy, BIND_PARAM);
        if (pk === TK_PAT_ASSIGN) work.setBindFlags(synthParam.bind, work.getBind(synthParam.bind).kindAndFlags | BIND_FLAG_HAS_DEFAULT);
        nextParams.push(withNodeOrigin(work, paramId, () => emitTempIdent(this.tb, synthParam)));
        withNodeOrigin(work, paramId, () => {
          this.lowerPattern(
            paramId,
            emitTempIdent(this.tb, synthParam),
            { kind: "decl", varKind: VAR_LET },
            prologue,
          );
        });
      } else {
        nextParams.push(this.visitNode(paramId));
        if (pk === TK_IDENT) {
          const bind = asBindingId(work.slotA(paramId));
          const flags = work.getBind(bind).kindAndFlags;
          if ((flags & BIND_FLAG_PARAM_PATTERN) !== 0) {
            // the checker writes one declaration per marked parameter, in parameter order.
            const destruct = readSliceAt(work, rawBody, patternCount++);
            this.visitStmtInto(asStmtId(destruct), prologue as NodeId[]);
            work.setBindFlags(bind, flags & ~BIND_FLAG_PARAM_PATTERN);
          }
        }
      }
    }

    if (patternCount > 0) {
      const body: NodeId[] = [];
      const len = readSliceLen(work, rawBody);
      for (let i = patternCount; i < len; i++) body.push(readSliceAt(work, rawBody, i));
      work.replaceSliceNodes(rawBody, body);
    }
    const nextBody = this.visitNode(rawBody);
    let init = asStmtId(NO_NODE);
    if (prologue.length > 0) {
      init = withNodeOrigin(work, fnId, () => this.ed.block(prologue));
    }

    work.replaceSliceNodes(fnId, [nextBody, ...nextParams]);
    if (init !== NO_NODE) {
      const ref = ensureFunctionDecl(work, this.typeTable, fnId, "");
      work.setDeclParameterInit(asDefRef(ref), init);
    }
    return fnId;
  }

  private visitCatchClause(catchId: NodeId): NodeId {
    const work = this.work;
    const b = work.slotB(catchId);
    const paramPatOr0 = asNodeId(work.extraAt(b));
    let bodyBlock = asStmtId(this.visitNode(asNodeId(work.extraAt(b + 1))));

    if (paramPatOr0 !== NO_NODE) {
      const pk = work.kindOf(paramPatOr0);
      if (pk === TK_IDENT) {
        const identBind = asBindingId(work.slotA(paramPatOr0));
        if (work.slotA(catchId) === 0) {
          work.setSlotA(catchId, identBind);
        }
        work.writeExtraAt(b, NO_NODE);
        work.freeNode(paramPatOr0);
      } else if (isPatternKind(pk)) {
        const unknownTy = this.typeTable.internUnknown();
        const existingBind = asBindingId(work.slotA(catchId));
        let catchInfo: SynthBindInfo;
        if (existingBind !== NO_BIND) {
          const rec = work.getBind(existingBind);
          catchInfo = {
            bind: existingBind,
            nameStr: work.internStr(rec.name),
            typeId: rec.typeId !== NO_TYPE ? rec.typeId : unknownTy,
          };
        } else {
          catchInfo = this.newTemp("err", unknownTy, BIND_CATCH);
          work.setSlotA(catchId, catchInfo.bind);
        }
        work.writeExtraAt(b, NO_NODE);

        const prologue: StmtId[] = [];
        withNodeOrigin(work, paramPatOr0, () => {
          this.lowerPattern(
            paramPatOr0,
            emitTempIdent(this.tb, catchInfo),
            { kind: "decl", varKind: VAR_LET },
            prologue,
          );
        });
        bodyBlock = this.prependStmtsToBody(catchId, prologue, bodyBlock);
      }
    }

    work.writeExtraAt(b + 1, bodyBlock);
    return catchId;
  }

  // ---- 2.4 Destructuring assignment expressions ([a, b] = rhs / ({ a } = rhs) -> HK_BLOCK_EXPR yielding the original right value) ----

  private desugarDestructAssign(assignId: NodeId): ExprId {
    const work = this.work;
    const exprType = work.typeOf(assignId);
    const rawLhs = asNodeId(work.slotA(assignId));
    const rawRhs = asExprId(work.slotB(assignId));

    const out = withNodeOrigin(work, assignId, (): ExprId => {
      const rhsExpr = this.visitExpr(rawRhs);
      const rhsTy = inferExprType(work, rhsExpr);
      const resTy = exprType !== NO_TYPE ? exprType : rhsTy;
      const rhsTemp = this.newTemp("rhs", resTy);
      const stmts: StmtId[] = [this.ed.letStmt(rhsTemp.bind, rhsExpr, VAR_CONST)];
      this.lowerPattern(rawLhs, emitTempIdent(this.tb, rhsTemp), { kind: "assign" }, stmts);
      return this.ed.blockExpr(resTy, stmts, emitTempIdent(this.tb, rhsTemp));
    });

    work.freeNode(assignId);
    return out;
  }

  // ---- 2.5 Core recursive pattern expansion (objects, arrays, defaults, object rest, array rest slice/iterator collection) ----

  private applyDefaultValue(
    rawValExpr: ExprId,
    defaultExpr: ExprId,
    targetTypeHint: LocalTypeId,
    outStmts?: StmtId[],
  ): ExprId {
    const boolTy = this.typeTable.internBoolean();
    const undefTy = this.typeTable.internUndefined();
    const rawTy = inferExprType(this.work, rawValExpr);
    const resolvedTy = targetTypeHint !== NO_TYPE ? targetTypeHint : stripUndefinedFromType(this.typeTable, rawTy);

    const setup = outStmts ?? [];
    const valTemp = this.ensureStoredInTemp(rawValExpr, "def", setup);
    const isUndef = this.ed.binary(boolTy, BOP_EQ, emitTempIdent(this.tb, valTemp), this.ed.litUndef(undefTy));
    const cond = this.ed.cond(resolvedTy, isUndef, defaultExpr, emitTempIdent(this.tb, valTemp, resolvedTy));
    return outStmts || !setup.length ? cond : this.ed.blockExpr(resolvedTy, setup, cond);
  }

  private lowerPattern(
    patId: NodeId,
    valExpr: ExprId,
    mode: PatternBindMode,
    outStmts: StmtId[],
  ): void {
    const work = this.work;
    const kind = work.kindOf(patId);

    if (kind === TK_PAT_ASSIGN) {
      const innerTarget = asNodeId(work.slotA(patId));
      const rawDefault = asExprId(work.slotB(patId));
      const visitedDefault = this.visitExpr(rawDefault);
      const targetTy = inferPatternTargetType(work, innerTarget);
      const resolvedExpr = withNodeOrigin(work, patId, () =>
        this.applyDefaultValue(valExpr, visitedDefault, targetTy, outStmts),
      );
      work.freeNode(patId);
      this.lowerPattern(innerTarget, resolvedExpr, mode, outStmts);
      return;
    }

    if (kind === TK_PAT_OBJECT) {
      this.lowerObjectPattern(patId, valExpr, mode, outStmts);
      return;
    }

    if (kind === TK_PAT_ARRAY) {
      this.lowerArrayPattern(patId, valExpr, mode, outStmts);
      return;
    }

    // Leaf binding or assignment target.
    if (mode.kind === "decl") {
      if (kind !== TK_IDENT) {
        throw new Error(`t4-patterns: expected TK_IDENT leaf in declaration pattern, got kind ${kind}`);
      }
      const bindId = asBindingId(work.slotA(patId));
      outStmts.push(withNodeOrigin(work, patId, () => this.ed.letStmt(bindId, valExpr, mode.varKind)));
      work.freeNode(patId);
      return;
    }

    if (kind === TK_IDENT && this.hasHeadTdz(asBindingId(work.slotA(patId)))) {
      outStmts.push(withNodeOrigin(work, patId, () =>
        this.ed.exprStmt(this.ed.seq(work.typeOf(patId), valExpr, this.uninitializedHead(patId))),
      ));
      return;
    }
    const visitedLhs = this.visitNode(patId);
    const assignTy = inferExprType(work, asExprId(visitedLhs));
    const resTy = assignTy !== NO_TYPE ? assignTy : inferExprType(work, valExpr);
    outStmts.push(
      withNodeOrigin(work, visitedLhs, () =>
        this.ed.exprStmt(this.tb.assign(resTy, AOP_ASSIGN, visitedLhs, valExpr)),
      ),
    );
  }

  private lowerObjectPattern(
    patId: NodeId,
    valExpr: ExprId,
    mode: PatternBindMode,
    outStmts: StmtId[],
  ): void {
    const work = this.work;
    const propCount = readSliceLen(work, patId);
    const propIds: NodeId[] = [];
    for (let i = 0; i < propCount; i++) {
      propIds.push(readSliceAt(work, patId, i));
    }

    const objTemp = withNodeOrigin(work, patId, () => this.ensureStoredInTemp(valExpr, "obj", outStmts));
    const excludedKeys: string[] = [];
    const excludedKeySet = new Set<string>(); // detour-ok: O(K) object pattern rest exclusion dedup replacing O(K^2) includes
    // Non-constant computed keys of a string dictionary, each held in a temp (evaluated once, in order).
    const dynamicKeys: SynthBindInfo[] = [];

    for (let i = 0; i < propIds.length; i++) {
      const propId = propIds[i]!;
      if (work.kindOf(propId) !== TK_PAT_PROP) {
        throw new Error(`t4-patterns: expected TK_PAT_PROP inside TK_PAT_OBJECT, got ${work.kindOf(propId)}`);
      }
      const isRest = (work.flagsOf(propId) & FLAG_PAT_REST) !== 0;
      const keyStr = asStrId(work.slotA(propId));
      const targetNode = asNodeId(readStructSlot(work, propId, 0));
      const defaultOr0 = asExprId(readStructSlot(work, propId, 1));
      const computedOr0 = asExprId(readStructSlot(work, propId, 2));

      if (isRest) {
        this.saveReference(targetNode, outStmts);
        const restTy = inferPatternTargetType(work, targetNode);
        const restVal = withNodeOrigin(work, propId, () =>
          this.buildObjectRestExpr(objTemp, excludedKeys, restTy, dynamicKeys),
        );
        work.freeNode(propId);
        this.lowerPattern(targetNode, restVal, mode, outStmts);
      } else if (computedOr0 !== NO_NODE) {
        const keyTemp = withNodeOrigin(work, propId, () => this.ensureStoredInTemp(this.visitExpr(computedOr0), "key", outStmts));
        dynamicKeys.push(keyTemp);
        this.saveReference(targetNode, outStmts);
        const targetTy = inferPatternTargetType(work, targetNode);
        let propVal = withNodeOrigin(work, propId, () =>
          this.ed.elem(targetTy, emitTempIdent(this.tb, objTemp), emitTempIdent(this.tb, keyTemp)),
        );
        if (defaultOr0 !== NO_NODE) {
          const visitedDef = this.visitExpr(defaultOr0);
          propVal = withNodeOrigin(work, propId, () =>
            this.applyDefaultValue(propVal, visitedDef, targetTy, outStmts),
          );
        }
        work.freeNode(propId);
        this.lowerPattern(targetNode, propVal, mode, outStmts);
      } else {
        const keyName = work.strings.get(keyStr);
        if (!excludedKeySet.has(keyName)) {
          excludedKeySet.add(keyName);
          excludedKeys.push(keyName);
        }
        this.saveReference(targetNode, outStmts);
        const memberTy = lookupObjectPropType(this.typeTable, objTemp.typeId, keyName);
        const targetTy = inferPatternTargetType(work, targetNode);
        const readTy = memberTy !== NO_TYPE ? memberTy : targetTy;

        let propVal = withNodeOrigin(work, propId, () =>
          this.ed.prop(readTy, emitTempIdent(this.tb, objTemp), keyStr),
        );
        if (defaultOr0 !== NO_NODE) {
          const visitedDef = this.visitExpr(defaultOr0);
          propVal = withNodeOrigin(work, propId, () =>
            this.applyDefaultValue(propVal, visitedDef, targetTy, outStmts),
          );
        }
        work.freeNode(propId);
        this.lowerPattern(targetNode, propVal, mode, outStmts);
      }
    }

    work.freeNode(patId);
  }

  private buildObjectRestExpr(
    objTemp: SynthBindInfo,
    excludedKeys: readonly string[],
    restType: LocalTypeId,
    dynamicKeys: readonly SynthBindInfo[] = [],
  ): ExprId {
    // Always copy own enumerable keys at run time through std `@lang objectRest` (like `{ ...src }` / Object.assign in t5-containers.ts):
    // under structural subtyping a source of a closed object type may still hold extra keys, another key order or object literal methods (MEM_METHOD), while prototype methods of class instances
    // are not own properties and are not copied.
    if (this.helpers.emitObjectRest === undefined) {
      throw new Error(`t4-patterns (${this.work.moduleKey}): an object rest pattern needs std's @lang objectRest, which is not in the program`);
    }
    return this.helpers.emitObjectRest(this.helperCtx(), emitTempIdent(this.tb, objTemp), excludedKeys, restType,
      dynamicKeys.map((k) => emitTempIdent(this.tb, k)));
  }

  private lowerArrayPattern(
    patId: NodeId,
    valExpr: ExprId,
    mode: PatternBindMode,
    outStmts: StmtId[],
  ): void {
    const work = this.work;
    const elemCount = readSliceLen(work, patId);
    const elemIds: NodeId[] = [];
    for (let i = 0; i < elemCount; i++) {
      elemIds.push(readSliceAt(work, patId, i));
    }

    const patTy = work.typeOf(patId);
    const srcTemp = withNodeOrigin(work, patId, () => this.ensureStoredInTemp(valExpr, "arr", outStmts));
    const effSrcTy = srcTemp.typeId !== NO_TYPE ? srcTemp.typeId : patTy;
    const useStaticIndexPath = effSrcTy === NO_TYPE || isStaticArrayOrTupleType(this.typeTable, effSrcTy);

    if (useStaticIndexPath) {
      const numTy = this.typeTable.internNumber();
      const boolTy = this.typeTable.internBoolean();
      const atEnd = (i: number): ExprId => this.ed.binary(boolTy, BOP_GE, this.ed.litNum(numTy, i),
        this.ed.prop(numTy, emitTempIdent(this.tb, srcTemp), work.internStr("length")));
      // Once a step finds no element the iteration is over, also when code run between two steps then makes the array longer.
      const effect = elemIds.findIndex((e) => e !== NO_NODE && this.runsCode(e));
      // An assignment reference runs before its step. Record exhaustion at the preceding step, even for a final target.
      const firstRun = mode.kind === "assign" && effect > 0 ? effect - 1 : effect;
      const ended = firstRun >= 0 && firstRun < elemIds.length - 1 ? this.newTemp("ended", boolTy) : undefined;
      for (let i = 0; i < elemIds.length; i++) {
        const elemId = elemIds[i]!;
        const step = (): void => {
          if (ended === undefined || i < firstRun) return;
          outStmts.push(i === firstRun ? this.ed.letStmt(ended.bind, atEnd(i), VAR_LET)
            : this.ed.ifStmt(atEnd(i), this.ed.exprStmt(this.tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(this.tb, ended), this.ed.litBool(boolTy, true)))));
        };
        const guarded = ended !== undefined && i > firstRun;
        if (elemId === NO_NODE) {
          step();
          continue;
        }
        if (work.kindOf(elemId) !== TK_PAT_ELEM) {
          throw new Error(`t4-patterns: expected TK_PAT_ELEM inside TK_PAT_ARRAY, got ${work.kindOf(elemId)}`);
        }
        const isRest = (work.flagsOf(elemId) & FLAG_PAT_REST) !== 0;
        const targetOr0 = asNodeId(work.slotA(elemId));
        const defaultOr0 = asExprId(work.slotB(elemId));

        if (targetOr0 === NO_NODE) {
          step();
          work.freeNode(elemId);
          continue;
        }

        if (mode.kind === "assign") this.saveReference(targetOr0, outStmts);
        step();
        if (isRest) {
          const targetTy = inferPatternTargetType(work, targetOr0);
          const elemBaseTy = arrayOrTupleElemType(this.typeTable, effSrcTy);
          const restArrTy =
            targetTy !== NO_TYPE
              ? targetTy
              : elemBaseTy !== NO_TYPE
                ? this.typeTable.internArray(elemBaseTy)
                : NO_TYPE;
          const sliceVal = withNodeOrigin(work, elemId, () =>
            this.buildArraySliceExpr(emitTempIdent(this.tb, srcTemp), i, restArrTy),
          );
          const restVal = !guarded ? sliceVal : withNodeOrigin(work, elemId, () =>
            this.ed.cond(restArrTy, emitTempIdent(this.tb, ended), this.ed.arrayLit(restArrTy, []), sliceVal));
          work.freeNode(elemId);
          this.lowerPattern(targetOr0, restVal, mode, outStmts);
        } else {
          const staticElemTy = arrayOrTupleElemType(this.typeTable, effSrcTy, i);
          const targetTy = inferPatternTargetType(work, targetOr0);
          const readTy = staticElemTy !== NO_TYPE ? staticElemTy : targetTy;
          let itemVal = withNodeOrigin(work, elemId, () =>
            this.ed.elem(readTy, emitTempIdent(this.tb, srcTemp), this.ed.litNum(numTy, i)),
          );
          if (guarded) {
            const undefTy = this.typeTable.internUndefined();
            const orUndef = this.typeTable.internUnion([readTy, undefTy]);
            // a tuple always has its required elements
            if (orUndef === readTy || this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, effSrcTy))?.tag !== TY_TUPLE) {
              itemVal = withNodeOrigin(work, elemId, () => this.ed.cond(orUndef, emitTempIdent(this.tb, ended), this.ed.litUndef(undefTy), itemVal));
            }
          }
          if (defaultOr0 !== NO_NODE) {
            const visitedDef = this.visitExpr(defaultOr0);
            itemVal = withNodeOrigin(work, elemId, () =>
              this.applyDefaultValue(itemVal, visitedDef, targetTy, outStmts),
            );
          }
          work.freeNode(elemId);
          this.lowerPattern(targetOr0, itemVal, mode, outStmts);
        }
      }
      work.freeNode(patId);
      return;
    }

    // Destructuring a general iterable (iterator protocol + rest collection loop + try-finally close on early exit)
    this.lowerIterableArrayPattern(patId, elemIds, srcTemp, effSrcTy, mode, outStmts);
    work.freeNode(patId);
  }

  /** Whether an array pattern's element, or a part of it, may run code of the program: anything but plain names, literals and functions. */
  private runsCode(node: NodeId): boolean {
    const work = this.work;
    switch (work.kindOf(node)) {
      case TK_IDENT: case TK_ARROW_FN: case TK_FN_EXPR:
        return false;
      case TK_PAT_ARRAY:
        if (!isStaticArrayOrTupleType(this.typeTable, work.typeOf(node))) return true;
        break;
      case TK_PAT_ELEM: case TK_PAT_ASSIGN: case HK_ARRAY_LIT: case HK_OBJECT_LIT: case HK_OBJ_PROP:
        break;
      default:
        return !isEffectFreeToDrop(work, asExprId(node));
    }
    let runs = false;
    forEachChild(work, node, (child) => { runs ||= child !== NO_NODE && this.runsCode(child); });
    return runs;
  }

  private buildArraySliceExpr(arrExpr: ExprId, startIndex: number, restType: LocalTypeId): ExprId {
    const numTy = this.typeTable.internNumber();
    const sliceProp = this.ed.prop(NO_TYPE, arrExpr, this.work.internStr("slice"));
    return this.tb.call(restType, sliceProp, [this.ed.litNum(numTy, startIndex)]);
  }

  private lowerIterableArrayPattern(
    patId: NodeId,
    elemIds: readonly NodeId[],
    srcTemp: SynthBindInfo,
    srcTy: LocalTypeId,
    mode: PatternBindMode,
    outStmts: StmtId[],
  ): void {
    const work = this.work;
    // The static type does not fix the iterator (lib interface, structural type, type parameter, union, ...): the value may be an array or string; use the std iteration protocol language items (t4-iter-protocol.ts).
    const proto = iterProtocolFor(work, this.typeTable, this.ed, this.helpers.langItem, "array destructuring", srcTy);
    const ed = this.ed;
    const tb = this.tb;
    const unknownTy = this.typeTable.internUnknown();
    const boolTy = this.typeTable.internBoolean();
    const undefTy = this.typeTable.internUndefined();
    const iterKeyStr = work.internStr(DEFAULT_ITERATOR_KEY);
    const nextStr = work.internStr("next");
    const doneStr = work.internStr("done");
    const valueStr = work.internStr("value");
    const pushStr = work.internStr("push");

    withNodeOrigin(work, patId, () => {
      const iterTemp = this.newTemp("iter", proto !== undefined ? proto.iterType : unknownTy);
      const doneTemp = this.newTemp("iterDone", boolTy);
      const getIterCall = proto !== undefined
        ? proto.open(emitTempIdent(tb, srcTemp))
        : tb.call(unknownTy, ed.prop(NO_TYPE, emitTempIdent(tb, srcTemp), iterKeyStr), []);
      outStmts.push(ed.letStmt(iterTemp.bind, getIterCall, VAR_CONST));
      outStmts.push(ed.letStmt(doneTemp.bind, ed.litBool(boolTy, false), VAR_LET));

      const iter = () => emitTempIdent(tb, iterTemp);
      const active = () => ed.unary(boolTy, UOP_NOT, emitTempIdent(tb, doneTemp));
      const done = (v: boolean) => ed.exprStmt(tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, doneTemp), ed.litBool(boolTy, v)));
      const cleanup = iteratorCleanup(this.helperCtx(), this.counter, iterTemp, active, proto);
      // A failed next/done/value completes the record. Arm close again
      // only after IteratorValue (elisions deliberately skip that read).
      const step = (ty: LocalTypeId, accept?: (v: ExprId) => StmtId): StmtId[] => {
        const setup = [done(true)];
        let more: ExprId;
        let value: () => ExprId;
        if (proto) {
          more = proto.step(iter(), !!accept);
          value = () => proto.value(iter(), ty);
        } else {
          const result = this.newTemp("step", unknownTy);
          setup.push(ed.letStmt(result.bind, tb.call(unknownTy, ed.prop(NO_TYPE, iter(), nextStr), []), VAR_CONST));
          more = ed.unary(boolTy, UOP_NOT, ed.prop(boolTy, emitTempIdent(tb, result), doneStr));
          value = () => ed.prop(ty, emitTempIdent(tb, result), valueStr);
        }
        setup.push(ed.ifStmt(more, ed.block(accept ? [accept(value()), done(false)] : [done(false)])));
        return setup;
      };
      // Assignment introduces no bindings visible outside the try. A
      // declaration instead protects just the initializer of each let,
      // including nested iterator opens, defaults and member reads.
      const statements: StmtId[] = mode.kind === "assign" ? [] : outStmts;
      const bind = (target: NodeId, value: ExprId) => {
        if (mode.kind === "assign") return this.lowerPattern(target, value, mode, statements);
        const nested: StmtId[] = [];
        this.lowerPattern(target, value, mode, nested);
        for (const st of nested) {
          if (work.kindOf(st) !== HK_LET) {
            outStmts.push(cleanup.guard([st], done(true), true));
            continue;
          }
          const init = asExprId(work.slotA(st));
          if (init !== NO_NODE && !isEffectFreeToDrop(work, init)) {
            const ty = inferExprType(work, init);
            const result = this.newTemp("guarded", ty);
            const store = ed.exprStmt(tb.assign(ty, AOP_ASSIGN, emitTempIdent(tb, result), init));
            work.setSlotA(st, ed.blockExpr(ty, [
              ed.letStmt(result.bind, asExprId(NO_NODE), VAR_LET), cleanup.guard([store], done(true), true),
            ], emitTempIdent(tb, result)));
          }
          outStmts.push(st);
        }
      };

      for (const elem of elemIds) {
        if (elem === NO_NODE) continue;
        const rest = (work.flagsOf(elem) & FLAG_PAT_REST) !== 0;
        const target = asNodeId(work.slotA(elem));
        const fallback = asExprId(work.slotB(elem));
        if (mode.kind === "assign") this.saveReference(target, statements);
        const ty = inferPatternTargetType(work, target);
        if (rest) {
          const array = this.newTemp("rest", ty !== NO_TYPE ? ty : this.typeTable.internArray(unknownTy));
          statements.push(ed.letStmt(array.bind, ed.arrayLit(array.typeId, []), VAR_CONST));
          const collect = step(unknownTy, v => ed.exprStmt(tb.call(NO_TYPE,
            ed.prop(NO_TYPE, emitTempIdent(tb, array), pushStr), [v])));
          statements.push(ed.loopStmt(asExprId(NO_NODE), NO_NODE,
            ed.block([ed.ifStmt(emitTempIdent(tb, doneTemp), ed.breakStmt()), ...collect]), undefined, FLAG_LOOP_WHILE));
          if (target !== NO_NODE) bind(target, emitTempIdent(tb, array));
        } else if (target === NO_NODE) {
          statements.push(ed.ifStmt(active(), ed.block(step(unknownTy))));
        } else {
          const valTy = ty !== NO_TYPE ? ty : unknownTy;
          const item = this.newTemp("elem", valTy === unknownTy ? valTy : this.typeTable.internUnion([valTy, undefTy]));
          statements.push(ed.letStmt(item.bind, ed.litUndef(undefTy), VAR_LET));
          statements.push(ed.ifStmt(active(), ed.block(step(valTy, v =>
            ed.exprStmt(tb.assign(valTy, AOP_ASSIGN, emitTempIdent(tb, item), v))))));
          const read = emitTempIdent(tb, item);
          bind(target, fallback === NO_NODE ? read : this.applyDefaultValue(read, this.visitExpr(fallback), ty, statements));
        }
        work.freeNode(elem);
      }
      outStmts.push(mode.kind === "assign" ? cleanup.guard(statements, done(true)) : cleanup.finish());
    });
  }
}

export function runT4Patterns(
  work: WorkSeg,
  typeTable: TypeTable,
  helpers: T4DesugarHelpers = {},
  counter: SynthTempCounter = { next: 0 },
): void {
  const pass = new PatternDesugarer(work, typeTable, counter, helpers);
  pass.run();
}
