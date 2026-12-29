import { ensureFunctionDecl } from "../../shared/function-decl.ts";
// @typelith/compiler/fe t6-closures pass (the last pass of TIR -> HIR):
// 1) input is the output of t6-classes;
// 2) walks the function nesting tree (module top level, SEC_DECLS functions/methods/constructors/accessors, TK_FUNC_DECL, TK_FN_EXPR, TK_ARROW_FN)
//    and analyzes cross-function capture of locals (isCaptured), second writes (isMutated), per-iteration refresh of classic for (BIND_FLAG_PER_ITER),
//    capture before initialization (TDZ / hoisted function declaration / recursive function expression) and locals shared across switch cases;
// 3) immutable captures build no box and use HK_CAPTURE_GET; mutable or PER_ITER captures intern TY_BOX(T) in the TypeTable and become HK_BOX_NEW / HK_BOX_GET / HK_BOX_SET;
// 4) lexical HK_THIS (including receivers of HK_SUPER_CTOR / HK_CALL_SUPER) in arrows (also nested arrows) captures the this of the nearest non-arrow function and becomes HK_CAPTURE_GET;
// 5) TK_ARROW_FN, TK_FN_EXPR and block-local TK_FUNC_DECL (hoisted to the block head as HK_LET + HK_CLOSURE) are all registered in SEC_DECLS and replaced by HK_CLOSURE;
// 6) the remaining TK_IDENT and plain `=` TK_ASSIGN become HK_LOCAL_GET/SET, HK_GLOBAL_GET/SET, HK_CAPTURE_GET, HK_BOX_GET/SET, HK_PROP_SET, HK_ELEM_SET;
//    all TK_* nodes are gone and the segment switches to STAGE_HIR.
// Capture analysis (data structures, first traversal, capture / boxing solving) is in t6-capture-analyze.ts (T6CaptureAnalyze); this file is the entry, function shells and
// closure declarations, binding storage classification and rewrite (T6ClosuresPass).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_BIND, NO_DEF, NO_NODE, NO_TYPE, asBindingId, asExprId, asNodeId, asStmtId, type BindingId, type DefRef,
  type ExprId, type LocalTypeId, type NodeId, type StmtId, asDefRef,
} from "../../../hir/ids.ts";
import {
  freeSubtree, withNodeOrigin,
  forEachChild, mapChildrenInPlace, readAssignOp, readHeadSliceAt, readHeadSliceLen,
  readLetBinding, readLetInit, readLetVarKind, readSliceAt, readSliceLen,
} from "../../../hir/tree/ops.ts";
import { canDelayRead } from "../../shared/eval-order.ts";
import { BOP_EQ, AOP_ASSIGN, CAT_EXPR, CONV_CHECK, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY, HK_BLOCK, HK_BLOCK_EXPR, HK_CALL_SUPER, HK_CASE, HK_CATCH, HK_ELEM, HK_ELEM_SET, HK_EXPR_STMT, HK_INSTANCEOF, HK_LOCAL_GET, HK_LIT_NUM, HK_LIT_STR, HK_LIT_BOOL, HK_LIT_BIGINT, HK_IF, HK_LET, HK_LOOP, HK_NEW_DIRECT, HK_SUPER_CTOR, HK_SWITCH, HK_THIS, NK_NONE, TK_ARROW_FN, TK_ASSIGN, TK_CLASS_DECL, TK_CLASS_EXPR, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, VAR_CONST, schemaOf, type NodeKind } from "../../../hir/schema.ts";
import { BIND_CONST, BIND_LET, DECL_GLOBAL, defRefIndex, isImportDefRef, isLocalDefRef, type WorkSeg, BIND_FLAG_BOXED, BIND_FLAG_CAPTURED, BIND_FLAG_HAS_DEFAULT, BIND_FLAG_MUTATED, BIND_FLAG_PER_ITER, BIND_FLAG_TDZ, BIND_FUNC, BIND_IMPORT, BIND_PARAM, DECL_FUNC, IMP_FUNC, makeLocalDefRef, DECL_FIELD, DECL_FLAG_STATIC } from "../../../hir/tree/segment.ts";
import { TypeTable } from "../../../hir/types/types.ts";
import { typeHasUndefined } from "./t6-tdz.ts";
import { makeLangCall, type LangCall, type LangItemLookup } from "../t5/t5-lang.ts";
import { LANG_TDZ_GET, LANG_TDZ_HOLE } from "../t5/t5-libbind.ts";
import { type ProgramIndex } from "../../assemble/program.ts";
import { takeShellParams, writeDeclParams } from "./t6-classes.ts";
import { markDefinitelyInitialized } from "./t6-definite-init.ts";
import { stripNullishType } from "../../shared/typemodel.ts";
import {
  OWNER_MODULE, T6CaptureAnalyze, THIS_SLOT_KEY, type BindInfo, type BindStorageKind,
  type OwnerInfo,
  switchFunctions,
} from "./t6-capture-analyze.ts";

// ---- 1. Public options and statistics interfaces ----

export interface T6ClosuresOptions {
  /** Type table of the segment (default work.types) */
  readonly types?: TypeTable | undefined;
  /** Optional read-only whole-program skeleton */
  readonly program?: ProgramIndex | undefined;
  /** References in this segment to std language items (shared by worker-entry with t5, t5-lang.ts): TDZ boxes call `@lang tdzHole / tdzGet` */
  readonly langItem?: LangItemLookup | undefined;
}

// ---- 2. Node context and subtree release ----

// ---- 3. T6ClosuresPass: entry, function shells and closure declarations, binding storage classification, rewrite (capture analysis is in t6-capture-analyze.ts) ----

class T6ClosuresPass extends T6CaptureAnalyze {
  private langCallFn: LangCall | undefined;
  private precomputedTopLevelGlobals: Uint8Array | null = null;

  /** Direct call to a std language item (the import record is created on first use, t5-lang.ts) */
  protected langCall(name: string, resTy: LocalTypeId, args: readonly ExprId[]): ExprId {
    this.langCallFn ??= makeLangCall(this.work, this.typeTable, this.ed, this.langItem);
    return this.langCallFn(name, resTy, args);
  }

  run(): void {

    this.normalizeTopLevelFunctionShells();
    this.initBindingsTable();
    this.analyzeModuleAndDecls();
    this.solveCapturesAndBoxing();
    this.rewriteAllBodies();

    this.work.stage = "hir";

  }

  // ---- 3.1 Preprocess top-level TK_FUNC_DECL and SEC_DECLS function shells so each function body has one owner ----

  protected normalizeTopLevelFunctionShells(): void {
    const work = this.work;

    // 1) Direct TK_FUNC_DECL in the top-level roots move into SEC_DECLS and no longer stay in roots as local closure statements.
    const rCount = work.rootCount();
    if (rCount > 0) {
      const keptRoots: NodeId[] = [];
      for (let i = 0; i < rCount; i++) {
        const r = work.rootAt(i);
        if (r === NO_NODE) continue;
        if (work.kindOf(r) === TK_FUNC_DECL) {
          const funcDef = this.ensureDeclForFnNode(r, "");
          const sliceLen = readHeadSliceLen(work, r);
          const bodyNode = sliceLen >= 1 ? readHeadSliceAt(work, r, 0) : NO_NODE;
          writeDeclParams(work, funcDef, takeShellParams(work, r));
          work.setDeclBody(funcDef, bodyNode);
          work.freeNode(r);
          continue;
        }
        keptRoots.push(r);
      }
      work.setRoots(keptRoots);
    }

    // Pre-filter candidate non-exported non-TDZ DECL_GLOBAL bindings; with none (or no top-level roots), skip TK_IDENT read/write tracking and do function shells and global localization scanning in one pass.
    let candidateGlobals: Uint8Array | null = null;
    const keptRootCount = work.rootCount();
    if (keptRootCount > 0 && work.bindCount > 0) {
      let exported: Set<number> | null = null;
      for (let b = 1; b <= work.bindCount; b++) {
        const rec = work.getBind(asBindingId(b));
        const low = rec.kindAndFlags & 0xff;
        if ((low !== BIND_LET && low !== BIND_CONST) || (rec.kindAndFlags & BIND_FLAG_TDZ) !== 0 || rec.ownerOrDef <= 0) continue;
        const ref = asDefRef(rec.ownerOrDef);
        if (!isLocalDefRef(ref)) continue;
        const dIdx = defRefIndex(ref);
        if (dIdx < 0 || dIdx >= work.declCount || work.getDecl(dIdx).kind !== DECL_GLOBAL) continue;
        if (exported === null && work.exportCount > 0) {
          exported = new Set<number>(); // detour-ok: O(1) exported DefRef lookup for top-level-only global check
          for (let i = 0; i < work.exportCount; i++) exported.add(work.getExport(i).targetDef as number);
        }
        if (exported !== null && exported.has(rec.ownerOrDef)) continue;
        if (candidateGlobals === null) candidateGlobals = new Uint8Array(work.bindCount + 1);
        candidateGlobals[b] = 1;
      }
    }

    const outsideGlobals = candidateGlobals !== null ? new Uint8Array(work.bindCount + 1) : null;
    const insideGlobals = candidateGlobals !== null ? new Uint8Array(work.bindCount + 1) : null;

    // 2) One combined scan: collect in-tree TK_ARROW_FN / TK_FN_EXPR / block TK_FUNC_DECL and, when there are candidate module globals, count top-level and in-function references.
    const inTreeFnDefs = new Set<DefRef>(); // detour-ok: in-tree closure DefRefs whose SEC_DECLS bodyNode must be deferred
    const inTreeFnNodes = new Set<NodeId>(); // detour-ok: in-tree closure AST NodeIds
    const visitedInFn = new Uint8Array(work.nodeCount);

    const walk = (node: NodeId, inside: boolean): void => {
      if (node === NO_NODE) return;
      const k = work.kindOf(node);
      if (k === NK_NONE) return;
      if (candidateGlobals !== null && k === HK_LET) {
        const decl = work.at(node, HK_LET);
        const b = readLetBinding(work, decl);
        if (candidateGlobals[b] && readLetInit(work, decl) === NO_NODE && !typeHasUndefined(this.typeTable, work.getBind(b).typeId)) {
          candidateGlobals[b] = 0;
        }
      }
      if (k === TK_IDENT) {
        if (candidateGlobals !== null) {
          const b = work.slotA(node);
          if (b > 0 && b < candidateGlobals.length && candidateGlobals[b] !== 0) (inside ? insideGlobals : outsideGlobals)![b] = 1;
        }
        return;
      }
      if (k === TK_ARROW_FN || k === TK_FN_EXPR || k === TK_FUNC_DECL) {
        inside = true;
        inTreeFnNodes.add(node);
        const rawDef = work.slotA(node);
        if (rawDef > 0) inTreeFnDefs.add(asDefRef(rawDef));
      }
      if (!inside && k !== TK_CLASS_DECL && k !== TK_CLASS_EXPR) return forEachChild(work, node, walkChildTop);
      if (node > 0 && node < visitedInFn.length) {
        if (visitedInFn[node] !== 0) return;
        visitedInFn[node] = 1;
      }
      forEachChild(work, node, walkChildInFn);
    };

    const walkChildTop = (node: NodeId): void => walk(node, false);
    const walkChildInFn = (node: NodeId): void => walk(node, true);

    for (let i = 0; i < keptRootCount; i++) {
      const r = work.rootAt(i);
      if (r !== NO_NODE) walkChildTop(r);
    }

    for (let dIdx = 0; dIdx < work.declCount; dIdx++) {
      const decl = work.getDecl(dIdx);
      if (decl.parameterInit !== NO_NODE) {
        walkChildInFn(decl.parameterInit);
      }
      const body = decl.bodyNode;
      if (body === NO_NODE || inTreeFnNodes.has(body)) continue;
      if (body > 0 && body < visitedInFn.length) {
        if (visitedInFn[body] !== 0) continue;
        visitedInFn[body] = 1;
      }
      const bk = work.kindOf(body);
      if (bk === NK_NONE) continue;
      if (bk === TK_IDENT) {
        if (candidateGlobals !== null) {
          const b = work.slotA(body);
          if (b > 0 && b < candidateGlobals.length && candidateGlobals[b] !== 0) insideGlobals![b] = 1;
        }
        continue;
      }
      forEachChild(work, body, walkChildInFn);
    }

    if (candidateGlobals !== null) {
      let anyTopOnly = false;
      for (let b = 1; b < candidateGlobals.length; b++) {
        if (candidateGlobals[b] && outsideGlobals![b] === 1 && insideGlobals![b] === 0) {
          candidateGlobals[b] = 2;
          anyTopOnly = true;
        } else {
          candidateGlobals[b] = 0;
        }
      }
      this.precomputedTopLevelGlobals = anyTopOnly ? candidateGlobals : null;
    } else {
      this.precomputedTopLevelGlobals = null;
    }

    // 3) Temporarily clear bodyNode of pre-registered SEC_DECLS entries of in-tree closures (refilled when the closure is rewritten); strip the inner block of standalone SEC_DECLS shells.
    for (let dIdx = 0; dIdx < work.declCount; dIdx++) {
      const defRef = makeLocalDefRef(dIdx);
      const body = work.getDecl(dIdx).bodyNode;
      if (body === NO_NODE) continue;

      if (inTreeFnDefs.has(defRef) || inTreeFnNodes.has(body)) {
        work.setDeclBody(defRef, NO_NODE);
        continue;
      }

      const bk = work.kindOf(body);
      if (bk === TK_FUNC_DECL || bk === TK_FN_EXPR || bk === TK_ARROW_FN) {
        const sliceLen = readHeadSliceLen(work, body);
        const innerBody = sliceLen >= 1 ? readHeadSliceAt(work, body, 0) : NO_NODE;
        writeDeclParams(work, defRef, takeShellParams(work, body));
        work.freeNode(body);
        work.setDeclBody(defRef, innerBody);
      }
    }
  }

  protected ensureDeclForFnNode(fnNode: NodeId, outerPrefix: string): DefRef {
    return ensureFunctionDecl(this.work, this.typeTable, fnNode, outerPrefix);
  }

  // ---- 3.2 Initialize the binding classification table ----

  /**
   * Module-level `let` / `const` (DECL_GLOBAL) that only the module's own top-level code reads and writes: not exported, not
   * named by any function, method, accessor, arrow or class body (SEC_DECLS bodies and the function / class nodes left in the
   * roots). Nothing else can observe them, so they are locals of the module's init function (registers instead of boxed
   * global slots and their TDZ flags). Computed during the single merged pre-pass above.
   */
  protected isTopLevelOnlyGlobal(bIdx: number): boolean {
    const table = this.precomputedTopLevelGlobals;
    return table !== null && bIdx < table.length && table[bIdx] === 2;
  }

  protected initBindingsTable(): void {
    const work = this.work;
    for (let bIdx = 1; bIdx <= work.bindCount; bIdx++) {
      const bId = asBindingId(bIdx);
      const rec = work.getBind(bId);
      const lowKind = rec.kindAndFlags & 0xff;
      const flags = rec.kindAndFlags;

      let storage: BindStorageKind = "local";
      let targetDef: DefRef = NO_DEF;

      if (rec.ownerOrDef > 0) {
        const ref = asDefRef(rec.ownerOrDef);
        let list = this.defToBinds.get(ref);
        if (list === undefined) {
          list = [];
          this.defToBinds.set(ref, list);
        }
        list.push(bId);

        if (isImportDefRef(ref) || lowKind === BIND_IMPORT) {
          storage = "global";
          targetDef = ref;
        } else if (isLocalDefRef(ref)) {
          const dIdx = defRefIndex(ref);
          if (dIdx >= 0 && dIdx < work.declCount) {
            const decl = work.getDecl(dIdx);
            if (decl.kind === DECL_GLOBAL && this.isTopLevelOnlyGlobal(bIdx)) {
              storage = "local";
            } else if (decl.kind === DECL_GLOBAL || (decl.kind === DECL_FIELD && (decl.flags & DECL_FLAG_STATIC) !== 0)) {
              storage = "global";
              targetDef = ref;
            } else if (lowKind === BIND_FUNC && decl.kind === DECL_FUNC) {
              // Provisionally top_func; demoted to local if a later block walk finds it is a block-local TK_FUNC_DECL or a named TK_FN_EXPR self binding.
              storage = "top_func";
              targetDef = ref;
            }
          }
        }
      }

      this.bindInfos.set(bId, {
        bindId: bId, name: rec.name, valueTy: this.validType(rec.typeId), rawKindAndFlags: flags, storage, targetDef,
        ownerId: OWNER_MODULE, isParam: lowKind === BIND_PARAM, isCatchParam: false, isHoistedLocalFunc: false, isFnExprSelfName: false,
        declContainerId: NO_NODE, declSwitchId: NO_NODE, declCaseId: NO_NODE, initSeq: 0,
        isPerIter: (flags & BIND_FLAG_PER_ITER) !== 0, isMutated: (flags & BIND_FLAG_MUTATED) !== 0,
        isCaptured: (flags & BIND_FLAG_CAPTURED) !== 0, capturedBeforeInit: false, crossSwitchCase: false,
        needsTdzFlag: (flags & BIND_FLAG_TDZ) !== 0, isBoxed: (flags & BIND_FLAG_BOXED) !== 0,
        hoistBoxAllocToContainerTop: false, boxBind: NO_BIND, boxTy: NO_TYPE, letWithoutInit: false, earlyInOwner: false,
        boxInnerTy: this.validType(rec.typeId),
      });
    }
  }

  // ---- 3.4' Boxes and TDZ ----

  /**
   * A box built before the declaration (block head / before switch): a TDZ box is born in TDZ (holds std's `@lang tdzHole()`);
   * the box of a hoisted function declaration gets the closure written at the block head and first holds undefined.
   */
  protected scopeTopBoxNew(bInfo: BindInfo): ExprId {
    if (bInfo.needsTdzFlag) return this.ed.boxNew(bInfo.boxTy, this.langCall(LANG_TDZ_HOLE, this.unknownTy(), []));
    return this.ed.boxNew(bInfo.boxTy, this.ed.litUndef(this.undefTy()));
  }

  /**
   * Reads a box as the declared type ty: a Value box (content unknown) is narrowed to ty with a check; with tdz, first std `@lang tdzGet(v, name)`
   * tests for the hole (throws ReferenceError, same message as V8).
   */
  protected boxRead(bInfo: BindInfo, boxRef: ExprId, ty: LocalTypeId, tdz: boolean): ExprId {
    const inner = bInfo.boxInnerTy;
    let v: ExprId = this.ed.boxGet(inner, boxRef);
    if (ty !== inner && this.deferred(bInfo)) {
      tdz = true;
      // A hoisted box contains a hole before declaration and undefined until the first write.
      // A lexical write tests only for the hole. A read must reject both states.
      if (bInfo.hoistBoxAllocToContainerTop) {
        const tmp = this.work.addBind(`$read${this.synthCounter++}`, inner, BIND_CONST);
        const missing = this.ed.binary(this.typeTable.internBoolean(), BOP_EQ, this.ed.localGet(inner, tmp), this.ed.litUndef(this.undefTy()));
        v = this.ed.blockExpr(inner, [this.ed.letStmt(tmp, v, VAR_CONST)],
          this.ed.cond(inner, missing, this.langCall(LANG_TDZ_HOLE, inner, []), this.ed.localGet(inner, tmp)));
      }
    }
    if (tdz) v = this.langCall(LANG_TDZ_GET, inner, [v, this.ed.litStr(this.typeTable.internString(), bInfo.name)]);
    return ty !== inner ? this.ed.convert(ty, CONV_CHECK, v) : v;
  }

  /** TDZ flags of a global read/write: FLAG_TDZ_CHECK when checked, plus FLAG_TDZ_EARLY when checked only because the module may be entered early (tdzEarlyRefs). */
  protected tdzFlags(checked: boolean, identId: NodeId): number {
    if (!checked) return 0;
    return this.tdzEarlyRefs.has(identId) ? FLAG_TDZ_CHECK | FLAG_TDZ_EARLY : FLAG_TDZ_CHECK;
  }

  /** Whether this reference needs a runtime TDZ check (tdzRefs of t6-capture-analyze; a local can only be checked through a TDZ box) */
  protected tdzChecked(bInfo: BindInfo, identId: NodeId): boolean {
    return this.tdzRefs.has(identId) && (bInfo.storage === "global" || bInfo.needsTdzFlag);
  }

  // ---- 3.5 Second traversal: rewrite all expressions, statements and function declarations into pure 55-node HIR ----

  protected rewriteAllBodies(): void {
    const work = this.work;
    const modOwner = this.owners[OWNER_MODULE]!;

    // 1) Rewrite the top-level roots statement stream.
    const rCount = work.rootCount();
    if (rCount > 0) {
      const rawRoots: NodeId[] = [];
      for (let i = 0; i < rCount; i++) {
        const r = work.rootAt(i);
        if (r !== NO_NODE) rawRoots.push(r);
      }
      const nextRoots = this.rewriteStmtList(NO_NODE, rawRoots, modOwner, true);
      work.setRoots(nextRoots);
    }

    // 2) Rewrite all initial top-level SEC_DECLS bodies (new in-tree closure bodies are written to SEC_DECLS by rewriteClosureExpr / rewriteBlockLocalFunc).
    for (const [defRef, fnOwner] of this.ownerByDeclDef.entries()) {
      if (fnOwner.astNode !== NO_NODE) continue;
      const dIdx = defRefIndex(defRef);
      const body = work.getDecl(dIdx).bodyNode;
      if (body === NO_NODE) continue;
      if (fnOwner.litClass !== NO_DEF && this.litClasses.get(fnOwner.litClass)!.siteOwnerId < 0) {
        // A literal class never constructed (literal in a dead branch pruned by t3): its members never run and its outer function does not exist,
        // so the body becomes `throw undefined` (no rewrite of references to outer locals).
        work.setDeclBody(defRef, withNodeOrigin(work, body, () => this.ed.block([this.ed.throwStmt(this.ed.litUndef(this.typeTable.internUndefined()))])));
        continue;
      }
      const loweredBody = this.rewriteFunctionRootBody(body, fnOwner);
      work.setDeclBody(defRef, loweredBody);
    }
  }

  protected buildParamBoxPrologue(fnOwner: OwnerInfo, originNode: NodeId): StmtId[] {
    const prologue: StmtId[] = [];
    for (let i = 0; i < fnOwner.paramBinds.length; i++) {
      const pBind = fnOwner.paramBinds[i]!;
      const bInfo = this.bindInfos.get(pBind);
      if (bInfo !== undefined && bInfo.isBoxed) {
        const boxStmt = withNodeOrigin(this.work, originNode, () => {
          const initVal = this.ed.localGet(bInfo.valueTy, pBind);
          return this.ed.letStmt(bInfo.boxBind, this.ed.boxNew(bInfo.boxTy, initVal), VAR_CONST);
        });
        prologue.push(boxStmt);
      }
    }
    return prologue;
  }

  protected rewriteFunctionRootBody(rawBody: NodeId, fnOwner: OwnerInfo): StmtId {
    const work = this.work;
    const prologue = this.buildParamBoxPrologue(fnOwner, rawBody);
    const init = work.getDecl(defRefIndex(fnOwner.declDefRef)).parameterInit;
    if (init !== NO_NODE) {
      prologue.push(asStmtId(this.rewriteNode(init, fnOwner)));
    }
    if (prologue.length > 0) {
      work.setDeclParameterInit(fnOwner.declDefRef, withNodeOrigin(work, rawBody, () => this.ed.block(prologue)));
    }
    const bk = work.kindOf(rawBody);
    if (bk !== NK_NONE && schemaOf(bk).category === CAT_EXPR) {
      const loweredExpr = asExprId(this.rewriteNode(rawBody, fnOwner));
      return withNodeOrigin(work, rawBody, () => this.ed.block([this.ed.returnStmt(loweredExpr)]));
    }
    const loweredStmt = asStmtId(this.rewriteNode(rawBody, fnOwner));
    if (work.kindOf(loweredStmt) === HK_BLOCK) return loweredStmt;
    return withNodeOrigin(work, rawBody, () => this.ed.block([loweredStmt]));
  }

  protected emitCaptureArgsForChild(parentOwner: OwnerInfo, childOwner: OwnerInfo, siteNode: NodeId): ExprId[] {
    const args: ExprId[] = [];
    for (let i = 0; i < childOwner.captures.length; i++) {
      const cap = childOwner.captures[i]!;
      if (cap.kind === "this") {
        const thisTy = this.validType(cap.thisTypeId);
        const arg = withNodeOrigin(this.work, siteNode, (): ExprId => {
          if (parentOwner.isArrow) {
            const pSlot = parentOwner.captureSlotMap.get(THIS_SLOT_KEY)!;
            return this.ed.captureGet(thisTy, pSlot, NO_BIND);
          }
          if (parentOwner.hasOwnThis) {
            return this.ed.thisExpr(thisTy);
          }
          return this.ed.litUndef(this.undefTy());
        });
        args.push(arg);
      } else {
        const bInfo = this.bindInfos.get(cap.origBind)!;
        const effectiveBind = bInfo.isBoxed ? bInfo.boxBind : bInfo.bindId;
        const effectiveTy = bInfo.isBoxed ? bInfo.boxTy : bInfo.valueTy;
        const arg = withNodeOrigin(this.work, siteNode, (): ExprId => {
          if (childOwner.selfNameBind === cap.origBind) return this.ed.litUndef(this.undefTy());
          if (!bInfo.isFnExprSelfName && parentOwner.id === bInfo.ownerId) {
            return this.ed.localGet(effectiveTy, effectiveBind);
          }
          return this.capturedRef(parentOwner, cap.origBind, effectiveTy, effectiveBind);
        });
        args.push(arg);
      }
    }
    return args;
  }

  protected liftAndLowerInTreeFn(fnNode: NodeId): OwnerInfo {
    const work = this.work;
    const childOwner = this.ownerByAstNode.get(fnNode)!;
    const sliceLen = readHeadSliceLen(work, fnNode);
    const rawBody = sliceLen >= 1 ? readHeadSliceAt(work, fnNode, 0) : NO_NODE;
    writeDeclParams(work, childOwner.declDefRef, takeShellParams(work, fnNode));

    const loweredBody =
      rawBody !== NO_NODE
        ? this.rewriteFunctionRootBody(rawBody, childOwner)
        : withNodeOrigin(work, fnNode, () => this.ed.block([]));
    work.setDeclBody(childOwner.declDefRef, loweredBody);
    return childOwner;
  }

  /** Function declarations at the top of their scope: the boxes first, so that they can name each other, then the closures. */
  private hoistFunctions(hoistedFuncNodes: readonly NodeId[], owner: OwnerInfo, out: StmtId[]): void {
    const work = this.work;
    for (let i = 0; i < hoistedFuncNodes.length; i++) {
      const fnStmt = hoistedFuncNodes[i]!;
      const childOwner = this.ownerByAstNode.get(fnStmt)!;
      const fnBind = this.resolveLocalFnBind(childOwner.declDefRef, fnStmt);
      const bInfo = this.bindInfos.get(fnBind)!;
      if (bInfo.isBoxed) {
        out.push(
          withNodeOrigin(work, fnStmt, () =>
            this.ed.letStmt(
              bInfo.boxBind,
              this.ed.boxNew(bInfo.boxTy, this.ed.litUndef(this.undefTy())),
              VAR_CONST,
            ),
          ),
        );
      }
    }

    // Hoist the bodies of all block-local TK_FUNC_DECL into SEC_DECLS and bind HK_LET(fnBind, HK_CLOSURE(...)) at the block head.
    for (let i = 0; i < hoistedFuncNodes.length; i++) {
      const fnStmt = hoistedFuncNodes[i]!;
      const childOwner = this.liftAndLowerInTreeFn(fnStmt);
      const fnBind = this.resolveLocalFnBind(childOwner.declDefRef, fnStmt);
      const bInfo = this.bindInfos.get(fnBind)!;
      const fnDecl = work.getDecl(defRefIndex(childOwner.declDefRef));
      const fnTy = this.validType(fnDecl.typeId !== NO_TYPE ? fnDecl.typeId : bInfo.valueTy);
      const capArgs = this.emitCaptureArgsForChild(owner, childOwner, fnStmt);
      // A recursive local function capturing itself (unboxed): the capture is evaluated before the binding is written, so that item is a placeholder undefined; HK_CLOSURE flags record "item k
      // is the closure itself" (k + 1) and the backend fills the slot after building the closure.
      const selfSlot = bInfo.isBoxed ? undefined : childOwner.captureSlotMap.get(fnBind as number);
      if (selfSlot !== undefined) {
        freeSubtree(work, capArgs[selfSlot]!);
        capArgs[selfSlot] = withNodeOrigin(work, fnStmt, () => this.ed.litUndef(this.undefTy()));
      }
      this.recordCaptureLayout(childOwner, capArgs, selfSlot);

      const bindStmt = withNodeOrigin(work, fnStmt, (): StmtId => {
        const closureExpr = this.ed.closure(fnTy, childOwner.declDefRef, capArgs);
        if (selfSlot !== undefined) work.setFlags(closureExpr, selfSlot + 1);
        if (bInfo.isBoxed) {
          const boxRef = this.ed.localGet(bInfo.boxTy, bInfo.boxBind);
          return this.ed.exprStmt(this.ed.boxSet(fnTy, boxRef, closureExpr));
        }
        return this.ed.letStmt(fnBind, closureExpr, VAR_CONST);
      });
      out.push(bindStmt);
      work.freeNode(fnStmt);
    }
  }

  /** moduleRoots: the module root statement list (its block-head boxes are registered under key NO_NODE) */
  protected rewriteStmtList(containerId: NodeId, rawStmts: readonly NodeId[], owner: OwnerInfo, moduleRoots = false): StmtId[] {
    const work = this.work;
    const out: StmtId[] = [];

    // 1) First insert at the block head the declarations of all boxes built early (forward capture / TDZ): `let x$box = HK_BOX_NEW[TDZ]()` (holding the TDZ hole).
    const hoistedBoxes = containerId !== NO_NODE || moduleRoots ? this.hoistedBoxBindsByContainer.get(containerId) : undefined;
    if (hoistedBoxes !== undefined) {
      for (let i = 0; i < hoistedBoxes.length; i++) {
        const origBind = hoistedBoxes[i]!;
        const bInfo = this.bindInfos.get(origBind)!;
        const allocStmt = withNodeOrigin(work, containerId, () => this.ed.letStmt(bInfo.boxBind, this.scopeTopBoxNew(bInfo), VAR_CONST));
        out.push(allocStmt);
      }
    }

    // 2) With mutually or self recursive boxed block-local TK_FUNC_DECL, allocate their boxes at the block head first, then write the closure values together.
    this.hoistFunctions(rawStmts.filter((st) => work.kindOf(st) === TK_FUNC_DECL), owner, out);

    // 3) t4 puts for initialization and loop in separate blocks. Boxes to refresh are passed only within this statement list.
    let refresh: BindInfo[] | undefined;
    for (let i = 0; i < rawStmts.length; i++) {
      const st = rawStmts[i]!;
      const kind = work.kindOf(st);
      if (kind === TK_FUNC_DECL || kind === NK_NONE) continue;
      if (kind === HK_LET) {
        const bind = this.bindInfos.get(readLetBinding(work, work.at(st, HK_LET)));
        if (bind?.isPerIter && bind.isBoxed) {
          if (refresh === undefined) refresh = [];
          refresh.push(bind);
        }
      }
      const lowered = kind === HK_LOOP
        ? this.rewriteLoopStmt(st, owner, refresh)
        : asStmtId(this.rewriteNode(st, owner));
      if (kind === HK_LOOP) refresh = undefined;
      if (lowered !== NO_NODE) out.push(lowered);
    }

    return out;
  }

  protected rewriteSingleStmtSlot(stmtId: NodeId, owner: OwnerInfo): StmtId {
    if (stmtId === NO_NODE) return asStmtId(NO_NODE);
    if (this.work.kindOf(stmtId) === TK_FUNC_DECL) {
      const list = this.rewriteStmtList(NO_NODE, [stmtId], owner);
      return withNodeOrigin(this.work, stmtId, () => this.ed.block(list));
    }
    return asStmtId(this.rewriteNode(stmtId, owner));
  }

  protected rewriteNode(id: NodeId, owner: OwnerInfo): NodeId {
    if (id === NO_NODE) return NO_NODE;
    const work = this.work;
    const kind = work.kindOf(id);
    if (kind === NK_NONE) return id;

    switch (kind) {
      case HK_BLOCK: {
        const len = readSliceLen(work, id);
        const raw: NodeId[] = [];
        for (let i = 0; i < len; i++) raw.push(readSliceAt(work, id, i));
        const nextStmts = this.rewriteStmtList(id, raw, owner);
        work.replaceSliceNodes(id, nextStmts);
        return id;
      }

      case HK_BLOCK_EXPR: {
        const len = readHeadSliceLen(work, id);
        const raw: NodeId[] = [];
        for (let i = 0; i < len; i++) raw.push(readHeadSliceAt(work, id, i));
        const nextStmts = this.rewriteStmtList(id, raw, owner);
        work.replaceSliceNodes(id, nextStmts);
        const rawRes = asNodeId(work.slotA(id));
        const nextRes = asExprId(this.rewriteNode(rawRes, owner));
        work.setSlotA(id, nextRes);
        if (work.typeOf(id) === NO_TYPE) {
          work.setType(id, this.validType(work.typeOf(nextRes)));
        }
        return this.withoutHeldInstance(id, nextStmts, nextRes);
      }

      case HK_IF: {
        work.setSlotA(id, this.rewriteNode(asNodeId(work.slotA(id)), owner));
        const b = work.slotB(id);
        work.writeExtraAt(b, this.rewriteSingleStmtSlot(asNodeId(work.extraAt(b)), owner));
        const elseStmt = asNodeId(work.extraAt(b + 1));
        if (elseStmt !== NO_NODE) {
          work.writeExtraAt(b + 1, this.rewriteSingleStmtSlot(elseStmt, owner));
        }
        return id;
      }

      case HK_SWITCH: {
        work.setSlotA(id, this.rewriteNode(asNodeId(work.slotA(id)), owner));
        const functions = switchFunctions(work, id);
        const caseLen = readHeadSliceLen(work, id);
        for (let i = 0; i < caseLen; i++) {
          const cNode = readHeadSliceAt(work, id, i);
          if (!work.is(cNode, HK_CASE)) continue;
          const testExpr = asNodeId(work.slotA(cNode));
          if (testExpr !== NO_NODE) work.setSlotA(cNode, this.rewriteNode(testExpr, owner));
          const sLen = readHeadSliceLen(work, cNode);
          const rawCaseStmts: NodeId[] = [];
          for (let j = 0; j < sLen; j++) {
            const st = readHeadSliceAt(work, cNode, j);
            if (work.kindOf(st) !== TK_FUNC_DECL) rawCaseStmts.push(st);
          }
          const nextCaseStmts = this.rewriteStmtList(cNode, rawCaseStmts, owner);
          work.replaceSliceNodes(cNode, nextCaseStmts);
        }

        // let/const boxes shared across cases and functions declared in clauses are built in the enclosing block before the switch, dominating all clauses.
        const switchBoxes = this.hoistedBoxBindsByContainer.get(id) ?? [];
        if (switchBoxes.length > 0 || functions.length > 0) {
          return withNodeOrigin(work, id, () => {
            const outerStmts: StmtId[] = [];
            for (let i = 0; i < switchBoxes.length; i++) {
              const bInfo = this.bindInfos.get(switchBoxes[i]!)!;
              outerStmts.push(this.ed.letStmt(bInfo.boxBind, this.scopeTopBoxNew(bInfo), VAR_CONST));
            }
            this.hoistFunctions(functions, owner, outerStmts);
            outerStmts.push(asStmtId(id));
            return this.ed.block(outerStmts);
          });
        }
        return id;
      }

      case HK_CATCH: {
        const b = work.slotB(id);
        let paramBind = asBindingId(work.slotA(id));
        const paramPat = asNodeId(work.extraAt(b));
        if (paramPat !== NO_NODE) {
          if (paramBind === NO_BIND && work.is(paramPat, TK_IDENT)) {
            paramBind = asBindingId(work.slotA(paramPat));
            work.setSlotA(id, paramBind);
          }
          work.writeExtraAt(b, NO_NODE);
          freeSubtree(work, paramPat);
        }
        let bodyStmt = this.rewriteSingleStmtSlot(asNodeId(work.extraAt(b + 1)), owner);
        if (paramBind !== NO_BIND) {
          const bInfo = this.bindInfos.get(paramBind);
          if (bInfo !== undefined && bInfo.isBoxed) {
            const initBoxStmt = withNodeOrigin(work, id, () => {
              const paramVal = this.ed.localGet(bInfo.valueTy, paramBind);
              return this.ed.letStmt(bInfo.boxBind, this.ed.boxNew(bInfo.boxTy, paramVal), VAR_CONST);
            });
            if (work.kindOf(bodyStmt) === HK_BLOCK && work.flagsOf(bodyStmt) === 0) {
              const len = readSliceLen(work, bodyStmt);
              const merged: NodeId[] = [initBoxStmt];
              for (let i = 0; i < len; i++) merged.push(readSliceAt(work, bodyStmt, i));
              work.replaceSliceNodes(bodyStmt, merged);
            } else {
              bodyStmt = withNodeOrigin(work, id, () => this.ed.block([initBoxStmt, bodyStmt]));
            }
          }
        }
        work.writeExtraAt(b + 1, bodyStmt);
        return id;
      }

      case HK_LOOP:
        return this.rewriteLoopStmt(id, owner);

      case HK_LET:
        return this.rewriteLetStmt(id, owner);

      case TK_ARROW_FN:
      case TK_FN_EXPR:
        return this.rewriteClosureExpr(id, owner);

      case TK_IDENT:
        return this.rewriteIdentRead(id, owner);

      case TK_ASSIGN:
        return this.rewriteAssignExpr(id, owner);

      case HK_NEW_DIRECT:
        return this.rewriteNewDirect(id, owner);

      case HK_THIS: {
        const thisTy = this.validType(work.typeOf(id));
        if (work.typeOf(id) === NO_TYPE) work.setType(id, thisTy);
        if (owner.isArrow) {
          const slot = owner.captureSlotMap.get(THIS_SLOT_KEY)!;
          const capGet = withNodeOrigin(work, id, () => this.ed.captureGet(thisTy, slot, NO_BIND));
          work.freeNode(id);
          return capGet;
        }
        return id;
      }

      case HK_SUPER_CTOR:
      case HK_CALL_SUPER: {
        mapChildrenInPlace(work, id, (c) => this.rewriteNode(c, owner));
        if (work.typeOf(id) === NO_TYPE) work.setType(id, this.voidTy());
        return id;
      }

      default: {
        const receiver = kind === HK_ELEM || kind === HK_ELEM_SET ? work.slotA(id) : NO_NODE;
        mapChildrenInPlace(work, id, (c) => c === receiver && work.is(c, TK_IDENT)
          ? this.rewriteIdentRead(c, owner, true) : this.rewriteNode(c, owner));
        if (schemaOf(kind).category === CAT_EXPR && work.typeOf(id) === NO_TYPE) {
          work.setType(id, this.unknownTy());
        }
        return id;
      }
    }
  }

  // ---- 3.6 HK_LET rewrite (top-level global initialization / box creation / plain local declaration) ----

  protected rewriteLetStmt(letId: NodeId, owner: OwnerInfo): StmtId {
    const work = this.work;
    const letNode = work.at(letId, HK_LET);
    const bindId = readLetBinding(work, letNode);
    const rawInit = readLetInit(work, letNode);
    const varKind = readLetVarKind(work, letNode);
    const loweredInit = rawInit !== NO_NODE ? asExprId(this.rewriteNode(rawInit, owner)) : asExprId(NO_NODE);

    const bInfo = this.bindInfos.get(bindId);
    if (bInfo === undefined) {
      work.setSlotA(letId, loweredInit);
      return asStmtId(letId);
    }

    // 1) Module top-level global declaration (SEC_BINDS binding points at DECL_GLOBAL) -> write back to the global slot with HK_GLOBAL_SET
    if (bInfo.storage === "global") {
      // Declaration without initializer: a type that includes undefined writes undefined (this is initialization; the TDZ flag is set with the write); otherwise (`let x!: T`,
      // `let g: number;`) nothing is written: the slot holds the runtime initial value and checked reads throw ReferenceError before the first write.
      if (loweredInit === NO_NODE && this.deferred(bInfo)) {
        const marker = bInfo.declarationMarker;
        if (marker !== undefined) {
          const bool = this.typeTable.internBoolean();
          const mark = withNodeOrigin(work, letId, () => this.ed.exprStmt(this.ed.globalSet(bool, marker, this.ed.litBool(bool, true))));
          work.freeNode(letId);
          return mark;
        }
        const emptyBlk = withNodeOrigin(work, letId, () => this.ed.block([]));
        work.freeNode(letId);
        return emptyBlk;
      }
      if (loweredInit === NO_NODE) {
        const undefInit = withNodeOrigin(work, letId, () => this.ed.exprStmt(this.ed.globalSet(this.undefTy(), bInfo.targetDef, this.ed.litUndef(this.undefTy()))));
        work.freeNode(letId);
        return undefInit;
      }
      if (varKind === VAR_CONST && (bInfo.rawKindAndFlags & 0xff) === BIND_CONST && !bInfo.isMutated) {
        const kind = work.kindOf(loweredInit);
        if (kind === HK_LIT_NUM || kind === HK_LIT_STR || kind === HK_LIT_BOOL || kind === HK_LIT_BIGINT) {
          work.setDeclLiteralInit(bInfo.targetDef, loweredInit);
        }
      }
      const setTy = this.validType(work.typeOf(loweredInit) !== NO_TYPE ? work.typeOf(loweredInit) : bInfo.valueTy);
      const setStmt = withNodeOrigin(work, letId, () =>
        this.ed.exprStmt(this.ed.globalSet(setTy, bInfo.targetDef, loweredInit)),
      );
      work.freeNode(letId);
      return setStmt;
    }

    // 2) Captured and mutable (or PER_ITER / forward-captured TDZ) local binding -> box it.
    if (bInfo.isBoxed) {
      return withNodeOrigin(work, letId, (): StmtId => {
        const initVal = loweredInit !== NO_NODE ? loweredInit :
          this.deferred(bInfo) && !bInfo.hoistBoxAllocToContainerTop ? this.langCall(LANG_TDZ_HOLE, this.unknownTy(), []) :
          this.ed.litUndef(this.undefTy());
        work.freeNode(letId);

        // If the empty box was already allocated at the block head / before the switch (capturedBeforeInit / crossSwitchCase), the declaration site becomes HK_BOX_SET with the initial value.
        if (bInfo.hoistBoxAllocToContainerTop) {
          const boxRef = this.ed.localGet(bInfo.boxTy, bInfo.boxBind);
          return this.ed.exprStmt(this.ed.boxSet(bInfo.boxInnerTy, boxRef, initVal));
        }

        return this.ed.letStmt(bInfo.boxBind, this.ed.boxNew(bInfo.boxTy, initVal), VAR_CONST);
      });
    }

    // 3) Unboxed local binding: update the initializer in place.
    const kept = withNodeOrigin(work, letId, () => this.ed.letStmt(bindId, loweredInit, varKind));
    work.freeNode(letId);
    return kept;
  }

  // ---- 3.7 HK_LOOP and per-iteration capture box refresh of classic for (PER_ITER) ----

  protected emitBoxRefreshStmts(originId: NodeId, refreshBinds: readonly BindInfo[]): StmtId[] {
    const out: StmtId[] = [];
    for (let i = 0; i < refreshBinds.length; i++) {
      const bInfo = refreshBinds[i]!;
      const refreshStmt = withNodeOrigin(this.work, originId, () => {
        const oldBoxGet = this.ed.boxGet(bInfo.boxInnerTy, this.ed.localGet(bInfo.boxTy, bInfo.boxBind));
        const freshBox = this.ed.boxNew(bInfo.boxTy, oldBoxGet);
        return this.ed.exprStmt(this.ed.localSet(bInfo.boxTy, bInfo.boxBind, freshBox));
      });
      out.push(refreshStmt);
    }
    return out;
  }

  protected rewriteLoopStmt(loopId: NodeId, owner: OwnerInfo, refresh?: readonly BindInfo[]): StmtId {
    const work = this.work;
    const off = work.slotB(loopId);
    const cond = asNodeId(work.extraAt(off));
    const update = asNodeId(work.extraAt(off + 1));
    const body = asNodeId(work.extraAt(off + 2));
    if (cond !== NO_NODE) work.writeExtraAt(off, this.rewriteNode(cond, owner));
    work.writeExtraAt(off + 2, this.rewriteSingleStmtSlot(body, owner));
    const lowered = update === NO_NODE ? NO_NODE : this.rewriteNode(update, owner);
    if (refresh === undefined || refresh.length === 0) {
      work.writeExtraAt(off + 1, lowered);
      return asStmtId(loopId);
    }

    // Fallthrough and continue (after any finally) share this edge even without an increment.
    const steps = this.emitBoxRefreshStmts(loopId, refresh);
    if (lowered !== NO_NODE) {
      steps.push(schemaOf(work.kindOf(lowered) as NodeKind).category === CAT_EXPR
        ? withNodeOrigin(work, lowered, () => this.ed.exprStmt(asExprId(lowered)))
        : asStmtId(lowered));
    }
    work.writeExtraAt(off + 1, withNodeOrigin(work, loopId, () => this.ed.block(steps)));

    // An initializer closure must keep the original cell before the very first test.
    const entry = refresh.filter(b => b.capturedInLoopInit);
    if (entry.length === 0) return asStmtId(loopId);
    return withNodeOrigin(work, loopId, () => this.ed.block([...this.emitBoxRefreshStmts(loopId, entry), asStmtId(loopId)]));
  }

  // ---- 3.8 Hoist TK_ARROW_FN / TK_FN_EXPR into SEC_DECLS and replace with HK_CLOSURE ----

  protected rewriteClosureExpr(fnNode: NodeId, parentOwner: OwnerInfo): ExprId {
    const work = this.work;
    const childOwner = this.liftAndLowerInTreeFn(fnNode);
    const fnDecl = work.getDecl(defRefIndex(childOwner.declDefRef));
    const closureTy = this.validType(work.typeOf(fnNode) !== NO_TYPE ? work.typeOf(fnNode) : fnDecl.typeId);

    const capArgs = this.emitCaptureArgsForChild(parentOwner, childOwner, fnNode);
    const closureExpr = withNodeOrigin(work, fnNode, () =>
      this.ed.closure(closureTy, childOwner.declDefRef, capArgs),
    );
    const selfSlot = childOwner.captureSlotMap.get(childOwner.selfNameBind);
    if (selfSlot !== undefined) work.setFlags(closureExpr, selfSlot + 1);
    this.recordCaptureLayout(childOwner, capArgs, selfSlot);
    work.freeNode(fnNode);
    return closureExpr;
  }

  private ownerBindRanks: Map<BindingId, number> | undefined;

  /** The position of a binding among the bindings of its declaring function, in declaration (BindingId) order. */
  private bindRankInOwner(b: BindInfo): number {
    if (this.ownerBindRanks === undefined) {
      const ranks = new Map<BindingId, number>();
      const next = new Map<number, number>();
      const all = [...this.bindInfos.values()].sort((x, y) => (x.bindId as number) - (y.bindId as number));
      for (const info of all) {
        const r = next.get(info.ownerId) ?? 0;
        ranks.set(info.bindId, r);
        next.set(info.ownerId, r + 1);
      }
      this.ownerBindRanks = ranks;
    }
    return this.ownerBindRanks.get(b.bindId) ?? 0;
  }

  /**
   * Writes the closure capture layout and summary into extra through column 10 of SEC_DECLS (sealed with the L2 HIR so hot reload reads it directly without rescanning the node pool). The summary has each slot's
   * type and the identity of the captured binding (name, boxed or not; the `this` slot is marked separately; no global index, so changes elsewhere in the module do not change every closure's summary): changing `log(a)` to `log(b)` (same type) must change it,
   * or hot reload keeps the `a` of the old environment slot. The self slot (k + 1 in HK_CLOSURE flags) is recorded by position, ignoring the placeholder undefined.
   */
  private recordCaptureLayout(childOwner: OwnerInfo, capArgs: readonly ExprId[], selfSlot: number | undefined): void {
    const declDefRef = childOwner.declDefRef;
    if (capArgs.length === 0) {
      this.work.setDeclCaptures(declDefRef, 0, []);
      return;
    }
    let h = 2166136261;
    const mix = (n: number): void => {
      h = Math.imul(h ^ (n & 0xff), 16777619);
      h = Math.imul(h ^ ((n >>> 8) & 0xff), 16777619);
      h = Math.imul(h ^ ((n >>> 16) & 0xff), 16777619);
      h = Math.imul(h ^ ((n >>> 24) & 0xff), 16777619);
    };
    const mixStr = (str: string): void => {
      mix(str.length);
      for (let j = 0; j < str.length; j++) h = Math.imul(h ^ str.charCodeAt(j), 16777619);
    };
    const words: number[] = [];
    mix(capArgs.length);
    mix(selfSlot === undefined ? 0 : selfSlot + 1);
    for (let i = 0; i < capArgs.length; i++) {
      const cap = childOwner.captures[i]!;
      if (cap.kind === "this") {
        mix(1);
        words.push(0, 0, 0, 0);
      } else {
        const bInfo = this.bindInfos.get(cap.origBind)!;
        mix(2);
        mixStr(bInfo.name);
        mix(bInfo.isBoxed ? 1 : 0);
        // lexical coordinate: how many function levels out the binding lives, and its place among its function's bindings in
        // declaration order (a shadowing inner `x` differs from the outer `x` of the same type; edits in other functions do not move it).
        // The walk goes out lexically (outerOwnerId: a literal class member's outer function is the literal's, its parentId is -1)
        // and stops at the module: `this.owners[-1]` is an out-of-range read the compiled compiler rejects (TypeError).
        let hops = 0;
        for (let id = childOwner.id; id >= 0 && id !== bInfo.ownerId; id = this.outerOwnerId(this.owners[id]!)) hops++;
        mix(hops);
        mix(this.bindRankInOwner(bInfo));
        words.push(this.work.internStr(bInfo.name), hops, this.bindRankInOwner(bInfo), bInfo.isBoxed ? 2 : 1);
      }
      words.push(i, i === selfSlot ? 1 : 0, this.work.typeOf(capArgs[i]!));
      mixStr(i === selfSlot ? "" : this.typeTable.canonKeyOf(this.work.typeOf(capArgs[i]!)));
    }
    const summary = h | 0;
    this.work.setDeclCaptures(declDefRef, summary === 0 ? 1 : summary, words);
  }

  // ---- 3.9 Final typing of the remaining TK_IDENT reads and plain `=` TK_ASSIGN lvalue writes ----

  protected resolveTargetDefType(ref: DefRef): LocalTypeId {
    if (ref === NO_DEF) return NO_TYPE;
    if (isLocalDefRef(ref)) {
      const idx = defRefIndex(ref);
      return idx >= 0 && idx < this.work.declCount ? this.work.getDecl(idx).typeId : NO_TYPE;
    }
    if (isImportDefRef(ref)) {
      const idx = defRefIndex(ref);
      return idx >= 0 && idx < this.work.importCount ? this.work.getImport(idx).localTypeId : NO_TYPE;
    }
    return NO_TYPE;
  }

  protected emitBoxRefForOwner(bInfo: BindInfo, owner: OwnerInfo, siteNode: NodeId): ExprId {
    return withNodeOrigin(this.work, siteNode, (): ExprId => {
      if (owner.id === bInfo.ownerId && !bInfo.isFnExprSelfName) {
        return this.ed.localGet(bInfo.boxTy, bInfo.boxBind);
      }
      return this.capturedRef(owner, bInfo.bindId, bInfo.boxTy, bInfo.boxBind);
    });
  }

  /**
   * Outer binding origBind captured by owner (its box if boxed): closures read the capture slot with HK_CAPTURE_GET; members of literal classes read the hidden field of the instance
   * HK_PROP(this, "$cap$x" / "$box$x").
   */
  protected capturedRef(owner: OwnerInfo, origBind: BindingId, ty: LocalTypeId, effectiveBind: BindingId): ExprId {
    if (owner.litClass !== NO_DEF) {
      const lit = this.litClasses.get(owner.litClass)!;
      return this.ed.prop(ty, this.ed.thisExpr(lit.classTy), lit.fields.get(origBind)!);
    }
    return this.ed.captureGet(ty, owner.captureSlotMap.get(origBind as number)!, effectiveBind);
  }

  /**
   * HK_NEW_DIRECT; a literal class with captures fills the hidden fields after construction (the constructor is the synthesized `this.k = k`, no member runs in between):
   * `{ const $litN = new $obj(..); $litN.$cap$x = x; $litN.$box$y = y$box; $litN }`
   */
  protected rewriteNewDirect(id: NodeId, owner: OwnerInfo): ExprId {
    const work = this.work;
    mapChildrenInPlace(work, id, (c) => this.rewriteNode(c, owner));
    const lit = this.litClasses.get(asDefRef(work.slotA(id)));
    if (lit === undefined || lit.captures.length === 0) return asExprId(id);
    return withNodeOrigin(work, id, (): ExprId => {
      const tmp = work.addBind(`$lit${this.synthCounter++}`, lit.classTy, BIND_CONST);
      const stmts: StmtId[] = [this.ed.letStmt(tmp, asExprId(id), VAR_CONST)];
      for (let i = 0; i < lit.captures.length; i++) {
        const bInfo = this.bindInfos.get(lit.captures[i]!)!;
        let value: ExprId;
        if (bInfo.isBoxed) value = this.emitBoxRefForOwner(bInfo, owner, id);
        else if (owner.id === bInfo.ownerId) value = this.ed.localGet(bInfo.valueTy, bInfo.bindId);
        else value = this.capturedRef(owner, bInfo.bindId, bInfo.valueTy, bInfo.bindId);
        const ty = bInfo.isBoxed ? bInfo.boxTy : bInfo.valueTy;
        stmts.push(this.ed.exprStmt(this.ed.propSet(ty, this.ed.localGet(lit.classTy, tmp), lit.fields.get(bInfo.bindId)!, value)));
      }
      return this.ed.blockExpr(lit.classTy, stmts, this.ed.localGet(lit.classTy, tmp));
    });
  }

  /**
   * t6-classes holds the left of `x instanceof T.C` in a temp while the alias T is read, since it cannot tell yet whether x may be
   * in its TDZ. Once x turns out initialized, the temp goes: HK_SEQ(alias read, HK_INSTANCEOF(x)).
   */
  private withoutHeldInstance(id: NodeId, stmts: readonly StmtId[], test: ExprId): NodeId {
    const work = this.work;
    if (stmts.length !== 2 || !work.is(test, HK_INSTANCEOF)) return id;
    const held = stmts[0]!, alias = stmts[1]!;
    if (!work.is(held, HK_LET) || !work.is(alias, HK_EXPR_STMT)) return id;
    const temp = asNodeId(work.slotA(test)), value = asExprId(work.slotA(held));
    if (!work.is(temp, HK_LOCAL_GET) || work.slotA(temp) !== work.slotB(held) || !canDelayRead(work, value)) return id;
    work.setSlotA(test, value);
    const seq = withNodeOrigin(work, id, () => this.ed.seq(work.typeOf(id), asExprId(work.slotA(alias)), test));
    for (const n of [temp, held, alias, id]) work.freeNode(n);
    return seq;
  }

  protected rewriteIdentRead(identId: NodeId, owner: OwnerInfo, indexed = false): ExprId {
    const work = this.work;
    const bindId = asBindingId(work.slotA(identId));
    const bInfo = this.bindInfos.get(bindId);

    if (bInfo === undefined) {
      const ty = this.validType(work.typeOf(identId));
      const getLocal = withNodeOrigin(work, identId, () => this.ed.localGet(ty, bindId));
      work.freeNode(identId);
      return getLocal;
    }

    const exprTy = this.validType(
      work.typeOf(identId) !== NO_TYPE ? work.typeOf(identId)
        : bInfo.valueTy !== NO_TYPE ? bInfo.valueTy : this.resolveTargetDefType(bInfo.targetDef),
    );
    const tdz = this.tdzChecked(bInfo, identId);

    // 1') An imported function taken as a value -> 0-capture HK_CLOSURE(import, []), as for top-level functions of this module.
    if (bInfo.storage === "global" && isImportDefRef(bInfo.targetDef) && work.getImport(defRefIndex(bInfo.targetDef)).kind === IMP_FUNC) {
      const clos = withNodeOrigin(work, identId, () => this.ed.closure(exprTy, bInfo.targetDef, []));
      work.freeNode(identId);
      return clos;
    }

    // 1) Read of a module top-level / imported variable -> HK_GLOBAL_GET(defRef)
    if (bInfo.storage === "global") {
      const getGlob = withNodeOrigin(work, identId, () => this.ed.globalGet(exprTy, bInfo.targetDef, this.tdzFlags(tdz, identId)));
      work.freeNode(identId);
      return getGlob;
    }

    // 2) Module top-level local function declaration as a first-class reference -> 0-capture HK_CLOSURE(funcDef, [])
    if (bInfo.storage === "top_func") {
      const clos = withNodeOrigin(work, identId, () => this.ed.closure(exprTy, bInfo.targetDef, []));
      work.freeNode(identId);
      return clos;
    }

    // 3) Boxed local binding -> HK_BOX_GET(HK_LOCAL_GET(boxBind) | HK_CAPTURE_GET(slot, boxBind))
    if (bInfo.isBoxed) {
      const boxRef = this.emitBoxRefForOwner(bInfo, owner, identId);
      // A box read has the declared type of the binding (box content type): the checker's narrowing at the read ignores writes by closures.
      // The binding type of a parameter with a default includes undefined (visible to callers, t4-patterns) but read sites in the body do not: the read type is the declared type.
      const boxTy = bInfo.valueTy !== NO_TYPE && (bInfo.rawKindAndFlags & BIND_FLAG_HAS_DEFAULT) === 0 ? bInfo.valueTy : exprTy;
      // Indexing requires a non-null receiver. Check the current box contents at
      // the read, even if another closure invalidated the flow narrowing.
      const readTy = indexed && exprTy !== boxTy && stripNullishType(this.typeTable, boxTy) === exprTy ? exprTy : boxTy;
      const boxGet = withNodeOrigin(work, identId, () => this.boxRead(bInfo, boxRef, readTy, tdz));
      work.freeNode(identId);
      return boxGet;
    }

    // 4) Unboxed cross-function read-only capture -> HK_CAPTURE_GET(captureSlot, bindId) (literal class members: HK_PROP(this, "$cap$x"))
    if (owner.id !== bInfo.ownerId || bInfo.isFnExprSelfName) {
      const capGet = withNodeOrigin(work, identId, () => this.capturedRef(owner, bindId, exprTy, bindId));
      work.freeNode(identId);
      return capGet;
    }

    // 5) Unboxed local of this function -> HK_LOCAL_GET(bindId)
    const locGet = withNodeOrigin(work, identId, () => this.ed.localGet(exprTy, bindId));
    work.freeNode(identId);
    return locGet;
  }

  protected rewriteAssignExpr(assignId: NodeId, owner: OwnerInfo): ExprId {
    const work = this.work;
    const assignNode = work.at(assignId, TK_ASSIGN);
    const op = readAssignOp(work, assignNode);
    if (op !== AOP_ASSIGN) {
      throw new Error(`t6-closures: unexpected non-plain TK_ASSIGN op=${op} at #${assignId} (must be desugared in t4)`);
    }

    const lhsId = work.slotA(assignId) as NodeId;
    const rawRhs = asNodeId(work.slotB(assignId));
    work.at(lhsId, TK_IDENT);
    const bindId = asBindingId(work.slotA(lhsId));
    const loweredRhs = asExprId(this.rewriteNode(rawRhs, owner));
    const bInfo = this.bindInfos.get(bindId);
    const resTy = this.validType(
      work.typeOf(assignId) !== NO_TYPE ? work.typeOf(assignId)
        : work.typeOf(loweredRhs) !== NO_TYPE ? work.typeOf(loweredRhs) : (bInfo?.valueTy ?? NO_TYPE),
    );

    if (bInfo !== undefined && bInfo.storage === "global") {
      const gSet = withNodeOrigin(work, assignId, () => {
        const checked = this.tdzChecked(bInfo, lhsId);
        const marker = bInfo.declarationMarker;
        if (!checked || marker === undefined) {
          return this.ed.globalSet(resTy, bInfo.targetDef, loweredRhs, this.tdzFlags(checked, lhsId));
        }
        const rhsTy = this.validType(work.typeOf(loweredRhs));
        const tmp = work.addBind(`$tdzv${this.synthCounter++}`, rhsTy, BIND_CONST);
        const check = this.ed.globalGet(this.typeTable.internBoolean(), marker, FLAG_TDZ_CHECK);
        return this.ed.blockExpr(resTy, [this.ed.letStmt(tmp, loweredRhs, VAR_CONST), this.ed.exprStmt(check)],
          this.ed.globalSet(resTy, bInfo.targetDef, this.ed.localGet(rhsTy, tmp)));
      });
      work.freeNode(lhsId); work.freeNode(assignId);
      return gSet;
    }

    if (bInfo !== undefined && bInfo.isBoxed) {
      const boxRef = this.emitBoxRefForOwner(bInfo, owner, lhsId);
      // Write in TDZ: evaluate the right side, check (read the box once, throw on the hole), then write: `{ const t = rhs; check(box); t }`.
      const value = !this.tdzChecked(bInfo, lhsId) ? loweredRhs : withNodeOrigin(work, assignId, (): ExprId => {
        const rhsTy = this.validType(work.typeOf(loweredRhs));
        const tmp = work.addBind(`$tdzv${this.synthCounter++}`, rhsTy, BIND_CONST);
        const check = this.boxRead(bInfo, this.emitBoxRefForOwner(bInfo, owner, lhsId), bInfo.boxInnerTy, true);
        return this.ed.blockExpr(rhsTy, [this.ed.letStmt(tmp, loweredRhs, VAR_CONST), this.ed.exprStmt(check)], this.ed.localGet(rhsTy, tmp));
      });
      const bSet = withNodeOrigin(work, assignId, () => this.ed.boxSet(resTy, boxRef, value));
      work.freeNode(lhsId); work.freeNode(assignId);
      return bSet;
    }

    const lSet = withNodeOrigin(work, assignId, () => this.ed.localSet(resTy, bindId, loweredRhs));
    work.freeNode(lhsId); work.freeNode(assignId);
    return lSet;
  }

}

export function runT6Closures(
  work: WorkSeg,
  typeTableOrOpts?: TypeTable | T6ClosuresOptions,
): void {
  const opts: T6ClosuresOptions =
    typeTableOrOpts instanceof TypeTable
      ? { types: typeTableOrOpts }
      : (typeTableOrOpts ?? {});
  const pass = new T6ClosuresPass(work, opts);
  pass.run();
  markDefinitelyInitialized(work, opts.program); // on the final HIR, before the segment is sealed
}
