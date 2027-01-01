import { canDelayRead, snapshotLValueRef } from "../../shared/eval-order.ts";
import { NO_NODE, asBindingId, asExprId, asNodeId, asStmtId, asStrId, type ExprId, type LocalTypeId, type StmtId, type NodeId } from "../../../hir/ids.ts";
import { HK_BLOCK_EXPR, HK_CASE, TK_IDENT, VAR_CONST } from "../../../hir/schema.ts";
import { copyNodes, inferExprType, createHirEditor, createTirBuilder, withNodeOrigin, type HirEditor, type TirNodeBuilder } from "../../../hir/tree/ops.ts";
import { BIND_TEMP, makeLocalDefRef, type WorkSeg } from "../../../hir/tree/segment.ts";
import type { TypeTable } from "../../../hir/types/types.ts";
import type { SynthBindInfo, SynthTempCounter } from "./t4-ops-chain.ts";
import type { T4HelperEmitCtx } from "./t4-patterns.ts";

export abstract class T4PassBase {
  protected readonly work: WorkSeg;
  protected readonly typeTable: TypeTable;
  protected readonly ed: HirEditor;
  protected readonly tb: TirNodeBuilder;
  protected readonly counter: SynthTempCounter;
  protected readonly visitChild = (child: NodeId): NodeId => this.visitNode(child);

  constructor(work: WorkSeg, typeTable: TypeTable, counter: SynthTempCounter) {
    this.work = work;
    this.typeTable = typeTable;
    this.ed = createHirEditor(work);
    this.tb = createTirBuilder(work);
    this.counter = counter;
  }

  protected abstract visitNode(id: NodeId): NodeId;
  protected abstract visitRoots(roots: NodeId[]): void;

  protected visitExpr(id: ExprId): ExprId {
    return asExprId(this.visitNode(id));
  }

  protected newTemp(prefix: string, type: LocalTypeId, kind: number = BIND_TEMP): SynthBindInfo {
    return this.work.allocTemp(prefix, this.counter.next++, type, kind);
  }

  protected ensureStoredInTemp(value: ExprId, prefix: string, setup: StmtId[]): SynthBindInfo {
    const w = this.work;
    if (w.kindOf(value) === TK_IDENT && canDelayRead(w, value)) {
      const bind = asBindingId(w.slotA(value)), nameStr = asStrId(w.slotB(value)), typeId = w.typeOf(value);
      w.freeNode(value);
      return { bind, nameStr, typeId };
    }
    const tmp = this.newTemp(prefix, inferExprType(w, value));
    setup.push(this.ed.letStmt(tmp.bind, value, VAR_CONST));
    return tmp;
  }

  protected saveReference(target: NodeId, setup: StmtId[]): void {
    snapshotLValueRef(this.ed, this.tb, target, setup, this.visitChild, this.counter);
  }

  protected helperCtx(): T4HelperEmitCtx {
    return { work: this.work, typeTable: this.typeTable, ed: this.ed, tb: this.tb };
  }

  run(): void {
    const work = this.work;
    const preExistingInit = new Uint8Array(work.declCount);
    for (let j = 0; j < preExistingInit.length; j++) {
      if (work.getDecl(j).parameterInit !== NO_NODE) preExistingInit[j] = 1;
    }
    const roots: NodeId[] = [];
    for (let i = 0, n = work.rootCount(); i < n; i++) roots.push(work.rootAt(i));
    if (roots.length) this.visitRoots(roots);
    for (let j = 0, n = work.declCount; j < n; j++) {
      const decl = work.getDecl(j);
      if (j < preExistingInit.length && preExistingInit[j] !== 0 && decl.parameterInit !== NO_NODE) {
        const nextInit = asStmtId(this.visitNode(decl.parameterInit));
        if (nextInit !== decl.parameterInit) work.setDeclParameterInit(makeLocalDefRef(j), nextInit);
      }
      const body = decl.bodyNode;
      if (body === NO_NODE) continue;
      const next = this.visitNode(body);
      if (next !== body) work.setDeclBody(makeLocalDefRef(j), next);
    }
  }
}

/** A pass in which a statement may become several, or none: lists of statements are made anew, and one that stands alone gets a block. */
export abstract class T4StatementPass extends T4PassBase {
  protected abstract visitStmtList(stmts: readonly StmtId[]): StmtId[];

  protected visitSingleStmtSlot(stmtId: StmtId): StmtId {
    if (stmtId === NO_NODE) return stmtId;
    const list = this.visitStmtList([stmtId]);
    return list.length === 1 ? list[0]! : withNodeOrigin(this.work, stmtId, () => this.ed.block(list));
  }

  /** The statements of a block, those of a case after its test, or those of a block expression before its result. */
  protected visitStatements(id: NodeId): NodeId {
    const work = this.work, kind = work.kindOf(id);
    const visitHead = (): void => work.setSlotA(id, this.visitNode(asNodeId(work.slotA(id))));
    if (kind === HK_CASE) visitHead();
    work.replaceSliceNodes(id, this.visitStmtList(copyNodes<StmtId>(work, id)));
    if (kind === HK_BLOCK_EXPR) visitHead();
    return id;
  }
}
