import { T4PassBase } from "./t4-base.ts";
// @typelith/compiler/fe t4-desugar third sub-pass and the unified entry:
// 1) removes TK_VAR_STMT (let/const -> HK_LET; using/await using -> HK_TRY in reverse stack order with a SuppressedError chain);
// 2) rewrites TK_FOR_IN via the std language item `@lang forInKeys` into TK_FOR_OF over the key array;
//    removes TK_FOR_OF (static TY_ARRAY/TY_TUPLE take an index HK_LOOP with no iterator allocation; others and for await use the iterator protocol + HK_TRY that calls return() on early exit);
// 3) turns TK_WHILE / TK_DO_WHILE / TK_FOR into HK_LOOP (keeps cond / update / body and continue; classic for header bindings are marked BIND_FLAG_PER_ITER);
// 4) runT4Desugar(work, typeTable, helpers) is the unified entry (removes all 18 target TK_* kinds and compound TK_ASSIGN).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { INTERNAL_KEY_PREFIX,
  NO_NODE,
  NO_TYPE,
  asBindingId,
  asExprId,
  asNodeId,
  asStmtId,
  asStrId,
  type DefRef, type ExprId,
  type LocalTypeId,
  type NodeId,
  type StmtId,
  type StrId,
} from "../../../hir/ids.ts";
import {
  withNodeOrigin, inferExprType,
  mapChildrenInPlace,
  readHeadSliceAt,
  readHeadSliceLen,
  readLetBinding,
  readLetVarKind,
  readSliceAt,
  readSliceLen,
} from "../../../hir/tree/ops.ts";
import {
  AOP_ASSIGN,
  BOP_ADD,
  BOP_LT,
  FLAG_FOR_AWAIT,
  FLAG_LOOP_DO_WHILE,
  FLAG_LOOP_FOR,
  FLAG_LOOP_WHILE,
  HK_BLOCK,
  HK_BLOCK_EXPR,
  HK_CASE,
  HK_IF,
  HK_LET,
  LOP_AND,
  NK_NONE,
  TK_ASSIGN_LOGICAL,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_IDENT,
  TK_LABELED,
  TK_OPT_CALL,
  TK_OPT_CHAIN,
  TK_OPT_ELEM,
  TK_OPT_PROP,
  TK_PAT_ARRAY,
  TK_PAT_ASSIGN,
  TK_PAT_ELEM,
  TK_PAT_OBJECT,
  TK_PAT_PROP,
  TK_TAGGED_TEMPLATE,
  TK_UPDATE,
  TK_VAR_STMT,
  TK_WHILE,
  UOP_NOT,
  CONV_CHECK,
  VAR_AWAIT_USING,
  VAR_CONST,
  VAR_LET,
  VAR_USING,
  type NodeKind,
  type VarDeclKind,
  CAT_STMT,
  FLAG_TRY_TRANSPARENT,
  TK_FUNC_DECL,
  schemaOf,
} from "../../../hir/schema.ts";
import {
  BIND_CATCH,
  BIND_FLAG_PER_ITER,
  BIND_TEMP,
  type WorkSeg,
} from "../../../hir/tree/segment.ts";
import { TY_FUNC, type TypeTable } from "../../../hir/types/types.ts";
import {
  emitNullishTest,
  emitTempIdent,
  runT4OpsChain,
  writeTarget,
  type SynthBindInfo,
  type SynthTempCounter,
} from "./t4-ops-chain.ts";
import {
  DEFAULT_ITERATOR_KEY,
  runT4Patterns,
  type T4DesugarHelpers,
} from "./t4-patterns.ts";

import { iteratorCleanup, iterProtocolFor, type IterProtocol } from "./t4-iter-protocol.ts";
import { arrayOrTupleElemType, isStaticArrayOrTupleType } from "../../shared/typemodel.ts";
import { FOR_IN_HAS_LANG, FOR_IN_KEYS_LANG } from "../../assemble/stdlib.ts";

export type { T4DesugarHelpers } from "./t4-patterns.ts";

/** The 18 TIR-only node kinds t4-desugar must eliminate (plus compound TK_ASSIGN with op !== AOP_ASSIGN) */
export const T4_ELIMINATED_KINDS: readonly NodeKind[] = [
  TK_TAGGED_TEMPLATE,
  TK_UPDATE,
  TK_ASSIGN_LOGICAL,
  TK_OPT_CHAIN,
  TK_OPT_PROP,
  TK_OPT_ELEM,
  TK_OPT_CALL,
  TK_PAT_OBJECT,
  TK_PAT_ARRAY,
  TK_PAT_PROP,
  TK_PAT_ELEM,
  TK_PAT_ASSIGN,
  TK_VAR_STMT,
  TK_WHILE,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_OF,
  TK_FOR_IN,
] as const;

// ---- LoopAndUsingDesugarer ----

interface DisposalState {
  readonly needsAwait: SynthBindInfo;
  readonly hasAwaited: SynthBindInfo;
}

class LoopAndUsingDesugarer extends T4PassBase {
  private readonly helpers: T4DesugarHelpers;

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
    this.work.setRoots(this.visitStmtList(roots.filter(r => r !== NO_NODE)));
  }

  // ---- 1. Statement sequences and reverse-order wrapping of using / await using ----

  private visitStmtList(stmts: readonly StmtId[], disposal?: DisposalState): StmtId[] {
    const out: StmtId[] = [];
    for (let i = 0; i < stmts.length; i++) {
      const st = stmts[i]!;
      if (st === NO_NODE) continue;
      const k = this.work.kindOf(st);
      if (k === NK_NONE) continue;

      if (k === TK_VAR_STMT) {
        const varKind = (this.work.flagsOf(st) & 0x7) as VarDeclKind;
        if (varKind === VAR_USING || varKind === VAR_AWAIT_USING) {
          // A function declaration belongs to the whole block: it stays out of the `try` that `using` opens.
          const restRaw: StmtId[] = [];
          for (const rest of stmts.slice(i + 1)) {
            if (this.work.kindOf(rest) === TK_FUNC_DECL) this.visitSingleStmtInto(rest, out);
            else restRaw.push(rest);
          }
          const wrapped = this.desugarUsingStmt(st, varKind === VAR_AWAIT_USING, restRaw, disposal);
          for (let j = 0; j < wrapped.length; j++) out.push(wrapped[j]!);
          return out;
        }
        out.push(this.desugarPlainVarStmt(st, varKind));
        continue;
      }

      this.visitSingleStmtInto(st, out);
    }
    return out;
  }

  private visitSingleStmtInto(stmtId: StmtId, out: StmtId[]): void {
    const k = this.work.kindOf(stmtId);
    if (k === NK_NONE) return;
    if (k === TK_VAR_STMT) {
      const varKind = (this.work.flagsOf(stmtId) & 0x7) as VarDeclKind;
      if (varKind === VAR_USING || varKind === VAR_AWAIT_USING) {
        const wrapped = this.desugarUsingStmt(stmtId, varKind === VAR_AWAIT_USING, []);
        for (let i = 0; i < wrapped.length; i++) out.push(wrapped[i]!);
        return;
      }
      out.push(this.desugarPlainVarStmt(stmtId, varKind));
      return;
    }
    if (k === TK_WHILE) {
      out.push(this.desugarWhile(stmtId));
      return;
    }
    if (k === TK_DO_WHILE) {
      out.push(this.desugarDoWhile(stmtId));
      return;
    }
    if (k === TK_FOR) {
      const expanded = this.desugarFor(stmtId);
      for (let i = 0; i < expanded.length; i++) out.push(expanded[i]!);
      return;
    }
    if (k === TK_FOR_OF || k === TK_FOR_IN) {
      const expanded = k === TK_FOR_OF ? this.desugarForOf(stmtId) : this.desugarForIn(stmtId);
      for (let i = 0; i < expanded.length; i++) out.push(expanded[i]!);
      return;
    }
    out.push(asStmtId(this.visitNode(stmtId)));
  }

  private visitSingleStmtSlot(stmtId: StmtId): StmtId {
    if (stmtId === NO_NODE) return asStmtId(NO_NODE);
    const list = this.visitStmtList([stmtId]);
    if (list.length === 0) {
      return withNodeOrigin(this.work, stmtId, () => this.ed.block([]));
    }
    if (list.length === 1) return list[0]!;
    return withNodeOrigin(this.work, stmtId, () => this.ed.block(list));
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
        if (testExpr !== NO_NODE) work.setSlotA(id, asExprId(this.visitNode(testExpr)));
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
        if (resExpr !== NO_NODE) work.setSlotA(id, asExprId(this.visitNode(resExpr)));
        return id;
      }

      case HK_IF: {
        work.setSlotA(id, this.visitNode(asNodeId(work.slotA(id))));
        const b = work.slotB(id);
        work.writeExtraAt(b, this.visitSingleStmtSlot(asStmtId(work.extraAt(b))));
        const elseStmt = asStmtId(work.extraAt(b + 1));
        if (elseStmt !== NO_NODE) {
          work.writeExtraAt(b + 1, this.visitSingleStmtSlot(elseStmt));
        }
        return id;
      }

      case TK_LABELED: {
        work.setSlotA(id, this.visitSingleStmtSlot(asStmtId(work.slotA(id))));
        return id;
      }

      case TK_VAR_STMT:
      case TK_WHILE:
      case TK_DO_WHILE:
      case TK_FOR:
      case TK_FOR_OF:
      case TK_FOR_IN:
        return this.visitSingleStmtSlot(asStmtId(id));

      default:
        mapChildrenInPlace(work, id, this.visitChild);
        return id;
    }
  }

  private visitExpr(id: ExprId): ExprId {
    return asExprId(this.visitNode(id));
  }

  // ---- 2. Plain let / const -> HK_LET; using / await using -> HK_TRY + SuppressedError ----

  private desugarPlainVarStmt(stmtId: StmtId, varKind: VarDeclKind): StmtId {
    const work = this.work;
    const targetNode = asNodeId(work.slotA(stmtId));
    const rawInit = asExprId(work.slotB(stmtId));
    const initExpr = rawInit !== NO_NODE ? this.visitExpr(rawInit) : asExprId(NO_NODE);

    if (work.kindOf(targetNode) !== TK_IDENT) {
      throw new Error(`t4-loops: expected TK_IDENT target in TK_VAR_STMT #${stmtId}, got ${work.kindOf(targetNode)}`);
    }
    const bindId = asBindingId(work.slotA(targetNode));
    const normKind: VarDeclKind = varKind === VAR_CONST ? VAR_CONST : VAR_LET;
    const letNode = withNodeOrigin(work, stmtId, () => this.ed.letStmt(bindId, initExpr, normKind));
    work.freeNode(targetNode);
    work.freeNode(stmtId);
    return letNode;
  }

  private buildSuppressedErrorExpr(disposeErr: ExprId, primaryErr: ExprId): ExprId {
    // std SuppressedError (emitSuppressedError in worker-entry; std is always in a dev program)
    if (this.helpers.emitSuppressedError === undefined) {
      throw new Error(`t4-loops (${this.work.moduleKey}): \`using\` needs std's SuppressedError, which is not in the program`);
    }
    return this.helpers.emitSuppressedError(this.helperCtx(), disposeErr, primaryErr);
  }

  private desugarUsingStmt(
    stmtId: StmtId,
    isAwait: boolean,
    followingRawStmts: readonly StmtId[],
    outerState?: DisposalState,
  ): StmtId[] {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;
    const targetNode = asNodeId(work.slotA(stmtId));
    const rawInit = asExprId(work.slotB(stmtId));
    if (work.kindOf(targetNode) !== TK_IDENT) {
      throw new Error(`t4-loops: 'using' target at #${stmtId} must be TK_IDENT`);
    }
    const resBind = asBindingId(work.slotA(targetNode));
    const visitedInit =
      rawInit !== NO_NODE
        ? this.visitExpr(rawInit)
        : withNodeOrigin(work, stmtId, () => ed.litUndef(this.typeTable.internUndefined()));

    // Process the following statements first: further using/await using nest in an inner HK_TRY, giving LIFO release.
    const boolTy = this.typeTable.internBoolean();
    const state = outerState ?? (isAwait || followingRawStmts.some((s) =>
      work.kindOf(s) === TK_VAR_STMT && (work.flagsOf(s) & 7) === VAR_AWAIT_USING)
      ? { needsAwait: this.newTemp("needsAwait", boolTy), hasAwaited: this.newTemp("hasAwaited", boolTy) }
      : undefined);
    const innerStmts = this.visitStmtList(followingRawStmts, state);

    const out = withNodeOrigin(work, stmtId, (): StmtId[] => {
      const undefTy = this.typeTable.internUndefined();
      const unknownTy = this.typeTable.internUnknown();

      const bindRec = work.getBind(resBind);
      const resTy = bindRec.typeId !== NO_TYPE ? bindRec.typeId : inferExprType(work, visitedInit);
      const rawRes = this.newTemp("usingRes", resTy);
      const letRawRes = ed.letStmt(rawRes.bind, visitedInit, VAR_CONST);
      const hasErrTemp = this.newTemp("hasErr", boolTy);
      const errTemp = this.newTemp("err", unknownTy);
      const letHasErr = ed.letStmt(hasErrTemp.bind, ed.litBool(boolTy, false), VAR_LET);
      const letErr = ed.letStmt(errTemp.bind, ed.litUndef(undefTy), VAR_LET);

      // catch (primaryErr) { err = primaryErr; hasErr = true; }
      const primaryCatchTemp = this.newTemp("primaryErr", unknownTy, BIND_CATCH);
      const primaryCatch = ed.catchClause(
        primaryCatchTemp.bind,
        NO_NODE,
        ed.block([
          ed.exprStmt(tb.assign(unknownTy, AOP_ASSIGN, emitTempIdent(tb, errTemp), emitTempIdent(tb, primaryCatchTemp))),
          ed.exprStmt(tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, hasErrTemp), ed.litBool(boolTy, true))),
        ]),
      );

      // GetDisposeMethod runs on the internal temp BEFORE initializing the user binding (TDZ holds while getter runs).
      const acquire = this.helpers.langItem?.(work, this.typeTable, "disposeMethod");
      if (acquire === undefined) throw new Error("using requires std's disposeMethod");
      const method = this.newTemp("dispose", unknownTy);
      const letMethod = ed.letStmt(method.bind, ed.callDirect(unknownTy, acquire.ref, [
        emitTempIdent(tb, rawRes), ed.litNum(this.typeTable.internNumber(), isAwait ? 1 : 0),
      ]), VAR_CONST);
      const letRes = ed.letStmt(resBind, emitTempIdent(tb, rawRes), VAR_CONST);
      const call = tb.call(unknownTy, emitTempIdent(tb, method), []);
      const mark = (flag: SynthBindInfo, value: boolean): StmtId =>
        ed.exprStmt(tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, flag), ed.litBool(boolTy, value)));
      const disposeBodyStmts: StmtId[] = [];
      if (isAwait && state !== undefined) {
        const result = this.newTemp("disposeResult", unknownTy);
        disposeBodyStmts.push(ed.letStmt(result.bind, call, VAR_CONST), mark(state.hasAwaited, true),
          ed.exprStmt(ed.awaitExpr(unknownTy, emitTempIdent(tb, result))));
      } else disposeBodyStmts.push(ed.exprStmt(call));

      const dispErrTemp = this.newTemp("disposeErr", unknownTy, BIND_CATCH);
      const suppressed = this.buildSuppressedErrorExpr(
        emitTempIdent(tb, dispErrTemp),
        emitTempIdent(tb, errTemp),
      );
      const mergedErr = ed.cond(
        unknownTy,
        emitTempIdent(tb, hasErrTemp),
        suppressed,
        emitTempIdent(tb, dispErrTemp),
      );
      const disposeCatch = ed.catchClause(
        dispErrTemp.bind,
        NO_NODE,
        ed.block([
          ed.exprStmt(tb.assign(unknownTy, AOP_ASSIGN, emitTempIdent(tb, errTemp), mergedErr)),
          ed.exprStmt(tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, hasErrTemp), ed.litBool(boolTy, true))),
        ]),
      );
      const innerDisposeTry = ed.tryStmt(ed.block(disposeBodyStmts), disposeCatch);

      const resNotNullish = ed.unary(boolTy, UOP_NOT, emitNullishTest(ed, tb, this.typeTable, rawRes));
      const guardDisposeIf = ed.ifStmt(resNotNullish, ed.block([innerDisposeTry]),
        isAwait && state !== undefined ? ed.block([mark(state.needsAwait, true)]) : NO_NODE);
      const cleanup: StmtId[] = [];
      const flushPending = (): void => {
        if (state === undefined) return;
        const pending = ed.logical(boolTy, LOP_AND, emitTempIdent(tb, state.needsAwait),
          ed.unary(boolTy, UOP_NOT, emitTempIdent(tb, state.hasAwaited)));
        cleanup.push(ed.ifStmt(pending, ed.block([
          ed.exprStmt(ed.awaitExpr(unknownTy, ed.litUndef(undefTy))), mark(state.needsAwait, false),
        ])));
      };
      if (!isAwait) flushPending();
      cleanup.push(guardDisposeIf);
      if (outerState === undefined) flushPending();
      const rethrowIf = ed.ifStmt(
        emitTempIdent(tb, hasErrTemp),
        ed.block([ed.throwStmt(emitTempIdent(tb, errTemp))]),
      );
      const finallyBlock = ed.block([...cleanup, rethrowIf]);

      const body = ed.block(innerStmts);
      const outerTry = ed.tryStmt(body, primaryCatch, finallyBlock);
      work.setFlags(outerTry, FLAG_TRY_TRANSPARENT);
      const flags = state !== undefined && outerState === undefined
        ? [state.needsAwait, state.hasAwaited].map((flag) => ed.letStmt(flag.bind, ed.litBool(boolTy, false), VAR_LET))
        : [];
      return [...flags, letRawRes, letMethod, letRes, letHasErr, letErr, outerTry];
    });

    work.freeNode(targetNode);
    work.freeNode(stmtId);
    return out;
  }

  // ---- 3. TK_WHILE / TK_DO_WHILE / TK_FOR -> HK_LOOP ----

  private desugarWhile(stmtId: StmtId): StmtId {
    const work = this.work;
    const labelStr = asStrId(work.slotA(stmtId));
    const b = work.slotB(stmtId);
    const condExpr = this.visitExpr(asExprId(work.extraAt(b)));
    const visitedBody = this.visitSingleStmtSlot(asStmtId(work.extraAt(b + 1)));

    const loopNode = withNodeOrigin(work, stmtId, () =>
      this.ed.loopStmt(condExpr, NO_NODE, visitedBody, labelStr, FLAG_LOOP_WHILE),
    );
    work.freeNode(stmtId);
    return loopNode;
  }

  private desugarDoWhile(stmtId: StmtId): StmtId {
    const work = this.work;
    const labelStr = asStrId(work.slotA(stmtId));
    const b = work.slotB(stmtId);
    const visitedBody = this.visitSingleStmtSlot(asStmtId(work.extraAt(b)));
    const condExpr = this.visitExpr(asExprId(work.extraAt(b + 1)));

    const loopNode = withNodeOrigin(work, stmtId, () =>
      this.ed.loopStmt(condExpr, NO_NODE, visitedBody, labelStr, FLAG_LOOP_DO_WHILE),
    );
    work.freeNode(stmtId);
    return loopNode;
  }

  private desugarFor(stmtId: StmtId): StmtId[] {
    const work = this.work;
    const labelStr = asStrId(work.slotA(stmtId));
    const b = work.slotB(stmtId);
    const rawInit = asNodeId(work.extraAt(b));
    const rawCond = asExprId(work.extraAt(b + 1));
    const rawUpdate = asExprId(work.extraAt(b + 2));
    const rawBody = asStmtId(work.extraAt(b + 3));

    // `for (using r = e; cond; upd) body` -> `{ using r = e; for (; cond; upd) body }`
    if (rawInit !== NO_NODE && work.kindOf(rawInit) === TK_VAR_STMT) {
      const vk = (work.flagsOf(rawInit) & 0x7) as VarDeclKind;
      if (vk === VAR_USING || vk === VAR_AWAIT_USING) {
        work.writeExtraAt(b, NO_NODE);
        return this.visitStmtList([asStmtId(rawInit), stmtId]);
      }
    }
    // several declarations (an HK_BLOCK of TK_VAR_STMTs): `for (using a = e, b = f; ...)` ->
    // `{ using a = e; using b = f; for (; ...) }` (one declaration list has one kind)
    if (rawInit !== NO_NODE && work.kindOf(rawInit) === HK_BLOCK && readSliceLen(work, rawInit) > 0) {
      const first = readSliceAt(work, rawInit, 0);
      const vk = work.kindOf(first) === TK_VAR_STMT ? ((work.flagsOf(first) & 0x7) as VarDeclKind) : undefined;
      if (vk === VAR_USING || vk === VAR_AWAIT_USING) {
        const decls: StmtId[] = [];
        for (let i = 0; i < readSliceLen(work, rawInit); i++) decls.push(asStmtId(readSliceAt(work, rawInit, i)));
        work.freeNode(rawInit);
        work.writeExtraAt(b, NO_NODE);
        return this.visitStmtList([...decls, stmtId]);
      }
    }

    const initStmts: StmtId[] = [];

    if (rawInit !== NO_NODE) {
      this.collectForInitStmts(stmtId, rawInit, initStmts);
    }

    const condExpr = rawCond !== NO_NODE ? this.visitExpr(rawCond) : asExprId(NO_NODE);
    const updateExpr = rawUpdate !== NO_NODE ? this.visitExpr(rawUpdate) : asExprId(NO_NODE);
    const visitedBody = this.visitSingleStmtSlot(rawBody);

    const updateStmt = updateExpr === NO_NODE ? NO_NODE : withNodeOrigin(work, updateExpr, () => this.ed.exprStmt(updateExpr));
    const loopNode = withNodeOrigin(work, stmtId, () =>
      this.ed.loopStmt(condExpr, updateStmt, visitedBody, labelStr, FLAG_LOOP_FOR),
    );
    work.freeNode(stmtId);

    if (initStmts.length === 0) return [loopNode];
    return [withNodeOrigin(work, loopNode, () => this.ed.block([...initStmts, loopNode]))];
  }

  private collectForInitStmts(
    forOrigin: NodeId,
    initNode: NodeId,
    outStmts: StmtId[],
  ): void {
    const work = this.work;
    const k = work.kindOf(initNode);

    if (k === TK_VAR_STMT) {
      const vk = (work.flagsOf(initNode) & 0x7) as VarDeclKind;
      const letStmt = this.desugarPlainVarStmt(asStmtId(initNode), vk);
      outStmts.push(letStmt);
      this.markLoopHeaderLet(letStmt);
      return;
    }

    if (k === HK_LET) {
      const rawInitExpr = asExprId(work.slotA(initNode));
      if (rawInitExpr !== NO_NODE) {
        work.setSlotA(initNode, this.visitExpr(rawInitExpr));
      }
      outStmts.push(asStmtId(initNode));
      this.markLoopHeaderLet(asStmtId(initNode));
      return;
    }

    if (k === HK_BLOCK) {
      const len = readSliceLen(work, initNode);
      const children: NodeId[] = [];
      for (let i = 0; i < len; i++) children.push(readSliceAt(work, initNode, i));
      work.freeNode(initNode);
      for (let i = 0; i < children.length; i++) {
        this.collectForInitStmts(forOrigin, children[i]!, outStmts);
      }
      return;
    }

    // what an expanded pattern leaves is statements already (`if`, `try`, loops)
    if (schemaOf(k as NodeKind)?.category === CAT_STMT) {
      this.visitSingleStmtInto(asStmtId(initNode), outStmts);
      return;
    }
    const expr = this.visitExpr(asExprId(initNode));
    outStmts.push(withNodeOrigin(work, forOrigin, () => this.ed.exprStmt(expr)));
  }

  private markLoopHeaderLet(letStmt: StmtId): void {
    if (!this.work.is(letStmt, HK_LET)) return;
    if (readLetVarKind(this.work, letStmt) !== VAR_LET) return;
    const bindId = readLetBinding(this.work, letStmt);
    // The enclosing block owns the header declarations and exactly one HK_LOOP.
    // Only these lets need copying. A for-of declaration executes anew in the body.
    const rec = this.work.getBind(bindId);
    if ((rec.kindAndFlags & 0xff) !== BIND_TEMP) this.work.setBindFlags(bindId, rec.kindAndFlags | BIND_FLAG_PER_ITER);
  }

  // ---- 5. TK_FOR_IN → TK_FOR_OF over the key array ----

  /**
   * `for (left in o) body` → `for (left of forInKeys(o)) body`: `@lang forInKeys` gives the keys and order of Object.keys (null / undefined have none).
   * Arrays may also be shortened, so each round asks whether the key is still there: `const $forIn = o; for (left of forInKeys($forIn)) if (forInHas(k, $forIn)) body`;
   * keys deleted in the loop (also through aliases) are skipped as in JS (k is the loop variable; when the left side is an existing lvalue, read into temp `$k`, test, then assign).
   * forInKeys returns a new array, so what follows is an ordinary array index for-of. The std language item is given by worker-entry from StdIndex (T4DesugarHelpers.langItem).
   */
  private desugarForIn(stmtId: StmtId): StmtId[] {
    const work = this.work;
    const labelStr = asStrId(work.slotA(stmtId));
    const b = work.slotB(stmtId);
    const left = asNodeId(work.extraAt(b));
    const obj = asExprId(work.extraAt(b + 1));
    const body = asStmtId(work.extraAt(b + 2));
    const langItem = (name: string): DefRef => {
      const item = this.helpers.langItem?.(work, this.typeTable, name);
      if (item === undefined) throw new Error(`t4-loops (${work.moduleKey}): \`for..in\` needs std's @lang ${name}, which is not in the program`);
      return item.ref;
    };
    const keysOf = langItem(FOR_IN_KEYS_LANG);
    const out: StmtId[] = [];
    const forOf = withNodeOrigin(work, stmtId, (): StmtId => {
      const strTy = this.typeTable.internString();
      const keysTy = this.typeTable.internArray(strTy, false);
      const objTy = inferExprType(work, obj);
      const hasKey = langItem(FOR_IN_HAS_LANG);
      const objTemp = this.newTemp("forIn", objTy);
      out.push(this.ed.letStmt(objTemp.bind, this.visitExpr(obj), VAR_CONST));
      const keys = this.ed.callDirect(keysTy, keysOf, [emitTempIdent(this.tb, objTemp)]);
      const boolTy = this.typeTable.internBoolean();
      const has = (key: ExprId): ExprId => this.ed.callDirect(boolTy, hasKey, [key, emitTempIdent(this.tb, objTemp)]);
      if (work.kindOf(left) === TK_VAR_STMT) {
        const target = asNodeId(work.slotA(left));
        if (work.kindOf(target) !== TK_IDENT) throw new Error(`t4-loops: expected TK_IDENT in for-in TK_VAR_STMT #${left}`);
        const keyRead = this.tb.ident(strTy, asBindingId(work.slotA(target)), asStrId(work.slotB(target)));
        return this.tb.forOfStmt(left, keys, this.ed.ifStmt(has(keyRead), body), false, labelStr);
      }
      const keyTemp = this.newTemp("forInKey", strTy);
      const key = emitTempIdent(this.tb, keyTemp);
      const assignLeft = this.ed.exprStmt(writeTarget(this.ed, this.tb, strTy, left, key));
      const guarded = this.ed.ifStmt(has(emitTempIdent(this.tb, keyTemp)), this.ed.block([assignLeft, body]));
      return this.tb.forOfStmt(this.ed.letStmt(keyTemp.bind, asExprId(NO_NODE), VAR_CONST), keys, guarded, false, labelStr);
    });
    work.freeNode(stmtId);
    for (const s2 of this.desugarForOf(forOf)) out.push(s2);
    return out;
  }

  // ---- 5. Removing TK_FOR_OF (static Array/Tuple index fast path vs. general iterator + try-finally return()) ----

  private desugarForOf(stmtId: StmtId): StmtId[] {
    const work = this.work;
    const labelStr = asStrId(work.slotA(stmtId));
    const isAwait = (work.flagsOf(stmtId) & FLAG_FOR_AWAIT) !== 0;
    const b = work.slotB(stmtId);
    const rawLeft = asNodeId(work.extraAt(b));
    const iterExpr = this.visitExpr(asExprId(work.extraAt(b + 1)));
    let rawBody = asStmtId(work.extraAt(b + 2));

    // For `for (using x of xs)` / `for await (await using x of xs)`, move the using declaration of x to the head of each iteration body.
    let effectiveLeft = rawLeft;
    if (work.kindOf(rawLeft) === TK_VAR_STMT) {
      const vk = (work.flagsOf(rawLeft) & 0x7) as VarDeclKind;
      if (vk === VAR_USING || vk === VAR_AWAIT_USING) {
        const elemHintTy = isAwait ? NO_TYPE : arrayOrTupleElemType(this.typeTable, inferExprType(work, iterExpr));
        const itemTemp = this.newTemp("forUsingItem", elemHintTy);
        work.setSlotB(rawLeft, withNodeOrigin(work, rawLeft, () => emitTempIdent(this.tb, itemTemp)));
        rawBody = withNodeOrigin(work, stmtId, () => this.ed.block([asStmtId(rawLeft), rawBody]));
        effectiveLeft = withNodeOrigin(work, stmtId, () =>
          this.ed.letStmt(itemTemp.bind, asExprId(NO_NODE), VAR_CONST),
        );
      }
    }

    const visitedBody = this.visitSingleStmtSlot(rawBody);
    const iterTy = inferExprType(work, iterExpr);

    if (!isAwait && isStaticArrayOrTupleType(this.typeTable, iterTy)) {
      return this.desugarForOfStaticArray(stmtId, labelStr, effectiveLeft, iterExpr, iterTy, visitedBody);
    }
    const proto = isAwait ? undefined : iterProtocolFor(work, this.typeTable, this.ed, this.helpers.langItem, "`for..of`", iterTy);
    if (proto !== undefined) {
      return this.desugarForOfProtocol(stmtId, labelStr, effectiveLeft, iterExpr, visitedBody, proto);
    }
    return this.desugarForOfIterator(stmtId, labelStr, isAwait, effectiveLeft, iterExpr, visitedBody);
  }

  /**
   * for-of whose static type does not fix the iterator (pinsIterator false) uses the std iteration protocol language items (header of `std/src/collections/iter.ts`):
   *
   *   const it = iterOpen(src); let needClose = false;
   *   try { loop { needClose = false; if (!iterStep(it)) break; needClose = true; x = it.value; body } }
   *   finally { if (needClose) iterClose(it); }
   *
   * GetIterator (iterOpen) knows arrays, strings, Map / Set, generators and any object with `[Symbol.iterator]`; on early exit iterClose calls the underlying iterator's
   * return() (a generator is resumed with return).
   */
  private desugarForOfProtocol(stmtId: StmtId, labelStr: StrId, leftId: NodeId, iterExpr: ExprId, visitedBody: StmtId, proto: IterProtocol): StmtId[] {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;
    const blockStmt = withNodeOrigin(work, stmtId, (): StmtId => {
      const boolTy = this.typeTable.internBoolean();
      const iterTemp = this.newTemp("iter", proto.iterType);
      const letIter = ed.letStmt(iterTemp.bind, proto.open(iterExpr), VAR_CONST);
      const needCloseTemp = this.newTemp("needClose", boolTy);
      const letNeedClose = ed.letStmt(needCloseTemp.bind, ed.litBool(boolTy, false), VAR_LET);
      const setNeedClose = (v: boolean): StmtId =>
        ed.exprStmt(tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, needCloseTemp), ed.litBool(boolTy, v)));
      const breakIfDone = ed.ifStmt(ed.unary(boolTy, UOP_NOT, proto.step(emitTempIdent(tb, iterTemp))), ed.breakStmt());
      const value = proto.value(emitTempIdent(tb, iterTemp));
      const bindItemStmt = this.bindForOfItem(stmtId, leftId, value);
      const loopNode = ed.loopStmt(
        asExprId(NO_NODE),
        NO_NODE,
        ed.block([setNeedClose(false), breakIfDone, setNeedClose(true), bindItemStmt, visitedBody]),
        labelStr,
        FLAG_LOOP_FOR,
      );
      const cleanup = iteratorCleanup(this.helperCtx(), this.counter, iterTemp, () => emitTempIdent(tb, needCloseTemp), proto);
      return ed.block([letIter, letNeedClose, cleanup.guard([loopNode], setNeedClose(false))]);
    });
    work.freeNode(stmtId);
    return [blockStmt];
  }

  /**
   * `step.value` read from the iterator protocol is unknown; if the loop variable has a more specific static type, pass it through a checked conversion (the same type as an element read on the
   * static array fast path), else in `for (const a of set) a[i]` the index read is on unknown (open-poly does not support it).
   */
  private itemAs(target: LocalTypeId, value: ExprId): ExprId {
    const unknownTy = this.typeTable.internUnknown();
    if (target === NO_TYPE || target === unknownTy || inferExprType(this.work, value) !== unknownTy) return value;
    return this.ed.convert(target, CONV_CHECK, value);
  }

  private bindForOfItem(
    originId: NodeId,
    leftId: NodeId,
    elemValExpr: ExprId,
  ): StmtId {
    const work = this.work;
    const lk = work.kindOf(leftId);

    if (lk === TK_VAR_STMT) {
      const vk = (work.flagsOf(leftId) & 0x7) as VarDeclKind;
      const target = asNodeId(work.slotA(leftId));
      if (work.kindOf(target) !== TK_IDENT) {
        throw new Error(`t4-loops: expected TK_IDENT in for-of TK_VAR_STMT #${leftId}`);
      }
      const bindId = asBindingId(work.slotA(target));
      const normKind: VarDeclKind = vk === VAR_CONST ? VAR_CONST : VAR_LET;
      const rec = work.getBind(bindId);
      elemValExpr = this.itemAs(rec.typeId, elemValExpr);
      work.freeNode(target);
      work.freeNode(leftId);
      return withNodeOrigin(work, originId, () => this.ed.letStmt(bindId, elemValExpr, normKind));
    }

    if (lk === HK_LET) {
      const bindId = asBindingId(work.slotB(leftId));
      const rec = work.getBind(bindId);
      elemValExpr = this.itemAs(rec.typeId, elemValExpr);
      work.setSlotA(leftId, elemValExpr);
      return asStmtId(leftId);
    }

    const visitedLhs = this.visitNode(leftId);
    const lhsTy = inferExprType(work, asExprId(visitedLhs));
    const resTy = lhsTy !== NO_TYPE ? lhsTy : inferExprType(work, elemValExpr);
    elemValExpr = this.itemAs(lhsTy, elemValExpr);
    return withNodeOrigin(work, originId, (): StmtId => {
      if (work.kindOf(visitedLhs) === TK_IDENT) return this.ed.exprStmt(writeTarget(this.ed, this.tb, resTy, visitedLhs, elemValExpr));
      // the element is read before the target's object and key are evaluated
      const item = this.newTemp("item", inferExprType(work, elemValExpr));
      return this.ed.block([this.ed.letStmt(item.bind, elemValExpr, VAR_CONST),
        this.ed.exprStmt(writeTarget(this.ed, this.tb, resTy, visitedLhs, emitTempIdent(this.tb, item)))]);
    });
  }

  private desugarForOfStaticArray(
    stmtId: StmtId,
    labelStr: StrId,
    leftId: NodeId,
    iterExpr: ExprId,
    iterTy: LocalTypeId,
    visitedBody: StmtId,
  ): StmtId[] {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;

    const blockStmt = withNodeOrigin(work, stmtId, (): StmtId => {
      const numTy = this.typeTable.internNumber();
      const boolTy = this.typeTable.internBoolean();
      const elemTy = arrayOrTupleElemType(this.typeTable, iterTy);
      const lengthStr = work.internStr("length");

      const arrTemp = this.newTemp("arr", iterTy);
      const idxTemp = this.newTemp("i", numTy);
      const letArr = ed.letStmt(arrTemp.bind, iterExpr, VAR_CONST);
      const letIdx = ed.letStmt(idxTemp.bind, ed.litNum(numTy, 0), VAR_LET);

      const arrLen = ed.prop(numTy, emitTempIdent(tb, arrTemp), lengthStr);
      const ltCond = ed.binary(boolTy, BOP_LT, emitTempIdent(tb, idxTemp), arrLen);

      const elemRead = ed.elem(elemTy, emitTempIdent(tb, arrTemp), emitTempIdent(tb, idxTemp));
      const bindItemStmt = this.bindForOfItem(stmtId, leftId, elemRead);

      const incExpr = tb.assign(
        numTy,
        AOP_ASSIGN,
        emitTempIdent(tb, idxTemp),
        ed.binary(numTy, BOP_ADD, emitTempIdent(tb, idxTemp), ed.litNum(numTy, 1)),
      );
      const incStmt = ed.exprStmt(incExpr);

      const loopNode = ed.loopStmt(
        ltCond,
        incStmt,
        ed.block([bindItemStmt, visitedBody]),
        labelStr,
        FLAG_LOOP_FOR,
      );
      return ed.block([letArr, letIdx, loopNode]);
    });

    work.freeNode(stmtId);
    return [blockStmt];
  }

  private desugarForOfIterator(
    stmtId: StmtId,
    labelStr: StrId,
    isAwait: boolean,
    leftId: NodeId,
    iterExpr: ExprId,
    visitedBody: StmtId,
  ): StmtId[] {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;

    const blockStmt = withNodeOrigin(work, stmtId, (): StmtId => {
      const unknownTy = this.typeTable.internUnknown();
      const boolTy = this.typeTable.internBoolean();
      const iterKeyStr = work.internStr(DEFAULT_ITERATOR_KEY);
      const asyncCall = (name: string, args: ExprId[]): ExprId => {
        const item = this.helpers.langItem?.(work, this.typeTable, name);
        if (item === undefined) throw new Error(`for await needs std's @lang ${name}`);
        const fn = this.typeTable.getType(item.type);
        const ret = fn?.tag === TY_FUNC ? fn.signatures[0]?.returnType : undefined;
        return ed.callDirect(ret ?? unknownTy, item.ref, args);
      };
      const nextStr = work.internStr("next");
      const doneStr = work.internStr("done");
      const valueStr = work.internStr(isAwait ? INTERNAL_KEY_PREFIX + "value" : "value"); // `for await` reads the record of the library

      const setupStmts: StmtId[] = [];
      const srcTemp = this.newTemp("iterable", inferExprType(work, iterExpr));
      setupStmts.push(ed.letStmt(srcTemp.bind, iterExpr, VAR_CONST));

      const opened = isAwait ? asyncCall("asyncIterOpen", [emitTempIdent(tb, srcTemp)])
        : tb.call(unknownTy, ed.prop(NO_TYPE, emitTempIdent(tb, srcTemp), iterKeyStr), []);
      const iterTemp = this.newTemp("iter", inferExprType(work, opened));
      const iter = (): ExprId => emitTempIdent(tb, iterTemp);
      setupStmts.push(ed.letStmt(iterTemp.bind, opened, VAR_CONST));

      const needCloseTemp = this.newTemp("needClose", boolTy);
      setupStmts.push(ed.letStmt(needCloseTemp.bind, ed.litBool(boolTy, false), VAR_LET));

      // Loop body: needClose = false; step = [await] iter.next(); if (step.done) break; needClose = true; let x = step.value; body
      const setNeedClose = (value: boolean) => ed.exprStmt(
        tb.assign(boolTy, AOP_ASSIGN, emitTempIdent(tb, needCloseTemp), ed.litBool(boolTy, value)),
      );
      const rawNextCall = isAwait ? asyncCall("asyncIterNext", [iter()]) : tb.call(unknownTy, ed.prop(NO_TYPE, emitTempIdent(tb, iterTemp), nextStr), []);
      const stepExpr: ExprId = isAwait ? ed.awaitExpr(unknownTy, rawNextCall) : rawNextCall;
      const stepTemp = this.newTemp("step", unknownTy);
      const letStep = ed.letStmt(stepTemp.bind, stepExpr, VAR_CONST);
      const breakIfDone = ed.ifStmt(
        isAwait ? asyncCall("asyncIterStep", [iter(), emitTempIdent(tb, stepTemp)]) : ed.prop(boolTy, emitTempIdent(tb, stepTemp), doneStr),
        ed.breakStmt(),
      );
      const stepVal = ed.prop(unknownTy, isAwait ? iter() : emitTempIdent(tb, stepTemp), valueStr);
      const item = this.newTemp("value", unknownTy);
      const bindItemStmt = this.bindForOfItem(stmtId, leftId, emitTempIdent(tb, item));

      const loopNode = ed.loopStmt(
        asExprId(NO_NODE),
        NO_NODE,
        ed.block([setNeedClose(false), letStep, breakIfDone, ed.letStmt(item.bind, stepVal, VAR_CONST), setNeedClose(true), bindItemStmt, visitedBody]),
        labelStr,
        FLAG_LOOP_FOR,
      );

      const asyncClose = () => ed.ifStmt(asyncCall("asyncIterReturn", [iter()]), ed.block([
        ed.exprStmt(asyncCall("asyncIterCloseCheck", [ed.awaitExpr(unknownTy, ed.prop(unknownTy, iter(), work.internStr(INTERNAL_KEY_PREFIX + "result")))])),
      ]));
      const cleanup = iteratorCleanup(this.helperCtx(), this.counter, iterTemp, () => emitTempIdent(tb, needCloseTemp),
        undefined, isAwait ? asyncClose : undefined);
      return ed.block([...setupStmts, cleanup.guard([loopNode], setNeedClose(false))]);
    });

    work.freeNode(stmtId);
    return [blockStmt];
  }
}

export function runT4Loops(
  work: WorkSeg,
  typeTable: TypeTable,
  helpers: T4DesugarHelpers = {},
  counter: SynthTempCounter = { next: 0 },
): void {
  const pass = new LoopAndUsingDesugarer(work, typeTable, counter, helpers);
  pass.run();
}

/**
 * Unified t4-desugar entry:
 * desugars all 18 target TK_* kinds and compound TK_ASSIGN in place on one WorkSeg in the order t4-patterns -> t4-ops-chain -> t4-loops;
 * derived primitive types added on the way are interned in the live type table of the WorkSeg.
 */
export function runT4Desugar(
  work: WorkSeg,
  typeTable: TypeTable,
  helpers: T4DesugarHelpers = {},
): void {
  work.types = typeTable; // live table: added derived types are encoded with typeWords at sealing
  const counter: SynthTempCounter = { next: 0 };

  runT4Patterns(work, typeTable, helpers, counter);
  runT4OpsChain(work, typeTable, counter, helpers.langItem);
  runT4Loops(work, typeTable, helpers, counter);
}
