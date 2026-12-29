// @typelith/compiler/fe capture analysis half of t6-closures: scope / capture / boxing data structures,
// the first traversal (function nesting tree, local declaration order, cross-scope reads, writes and this events, captures before TDZ initialization) and solving capture slots / lexical this of arrows /
// the set of boxes to build (T6CaptureAnalyze). The entry, function shell preprocessing and closure declaration emission, binding storage classification and the second rewrite pass are in t6-closures.ts
// (T6ClosuresPass extends T6CaptureAnalyze).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_BIND, NO_DEF, NO_NODE, NO_TYPE, asBindingId, asDefRef, asNodeId, type BindingId, type DefRef, type LocalTypeId, type NodeId,
  type StrId,
} from "../../../hir/ids.ts";
import {
  forEachChild, readHeadSliceAt, readHeadSliceLen, readLetBinding, readLetInit, readSliceAt, readSliceLen,
  createHirEditor, readStructSlot, type HirEditor,
} from "../../../hir/tree/ops.ts";
import {
  HK_BLOCK, HK_BLOCK_EXPR, HK_CALL_DIRECT, HK_CASE, HK_CLOSURE, HK_CATCH, HK_CONVERT, HK_LET, HK_LOOP, HK_NEW_DIRECT, HK_SWITCH, HK_THIS, NK_NONE,
  TK_ARROW_FN, TK_ASSIGN, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT,
  FLAG_TRY_TRANSPARENT, HK_TRY,
} from "../../../hir/schema.ts";
import {
  BIND_CONST, defRefIndex, type WorkSeg, BIND_FLAG_BOXED, BIND_FLAG_CAPTURED, BIND_FLAG_MUTATED, BIND_FLAG_PER_ITER,
  BIND_FLAG_TDZ, BIND_LET, DECL_GLOBAL, DECL_CLASS, DECL_CTOR, DECL_FLAG_LITERAL, DECL_FUNC, DECL_GETTER, DECL_METHOD, DECL_SETTER, NO_OWNER_DECL, makeLocalDefRef,
  DECL_FIELD,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_REFLECT,
} from "../../../hir/tree/segment.ts";
import { TypeTable } from "../../../hir/types/types.ts";
import { type ProgramIndex } from "../../assemble/program.ts";
import { declPathTaken } from "../../shared/function-decl.ts";
import type { T6ClosuresOptions } from "./t6-closures.ts";
import {
  NEVER_RUNS, globalAccessNeedsCheck, isImportedVariable, isModuleGlobal, isModuleInert, mayBeEnteredEarly, ownerRunTimes,
  typeHasUndefined, type TdzFuncRef, type TdzOwner,
} from "./t6-tdz.ts";

// ---- 2. Internal scope / capture / boxing analysis data structures ----

export const OWNER_MODULE = 0;
export const THIS_SLOT_KEY = -1;

export type CaptureItem =
  | { readonly kind: "this"; thisTypeId: LocalTypeId }
  | { readonly kind: "bind"; readonly origBind: BindingId };

export interface OwnerInfo {
  readonly id: number;
  readonly parentId: number;
  readonly isArrow: boolean;
  readonly hasOwnThis: boolean;
  declDefRef: DefRef;
  readonly declPathPrefix: string;
  readonly astNode: NodeId;
  readonly paramBinds: BindingId[];
  selfNameBind: BindingId;
  selfNameUsed: boolean;
  creationSeq: number;
  readonly captures: CaptureItem[];
  readonly captureSlotMap: Map<number, number>;
  /** Owning class of a method / accessor of a literal class (else NO_DEF). Its captures travel in hidden fields of the instance; its outer function is the one holding the literal. */
  litClass: DefRef;
  /**
   * Root block of the function body (HK_BLOCK; NO_NODE for expression-bodied arrows): TDZ boxes of locals accessed before their declaration in the same function are built here.
   * NO_NODE for a module; its boxes are registered under key NO_NODE of hoistedBoxBindsByContainer and built by the module root statement list.
   */
  rootBlock: NodeId;
}

/**
 * Literal class (DECL_FLAG_LITERAL): member bodies reference outer locals as usual and the instance carries the captures. A read-only, initialized binding stores the value
 * (hidden field `$cap$x: T`); a boxed one (written, TDZ, cross-case, per-iteration) stores the outer box (`$box$x: Box<T>`). The function holding the literal `new $obj(..)`
 * is the outer function of every member (outerOwnerId) and the creationSeq of a member is the time the literal is evaluated.
 */
export interface LitClassInfo {
  readonly classDef: DefRef;
  readonly classTy: LocalTypeId;
  readonly declPath: string;
  /**
   * Function holding the literal (HK_NEW_DIRECT) and the earliest evaluation time; -1 = not seen (a literal in a dead branch pruned by t3: members never run and
   * t6-closures replaces their bodies with `throw`). One function may have several construction sites (field initializers cloned into several `super()` branches of a derived class).
   */
  siteOwnerId: number;
  siteSeq: number;
  /** switch clause (switch → case) holding the construction site: references in members are judged cross-case by it */
  siteCases: ReadonlyMap<NodeId, NodeId>;
  /** Outer bindings captured by the members (including nested functions), in order of first reference */
  readonly captures: BindingId[];
  /** Binding → hidden field name (registered after solveCapturesAndBoxing decides boxes) */
  readonly fields: Map<BindingId, StrId>;
}

export type BindStorageKind = "global" | "top_func" | "local";

export interface BindInfo {
  readonly bindId: BindingId; readonly name: string; valueTy: LocalTypeId; readonly rawKindAndFlags: number;
  storage: BindStorageKind; targetDef: DefRef; ownerId: number;
  isParam: boolean; isCatchParam: boolean; isHoistedLocalFunc: boolean; isFnExprSelfName: boolean;
  declContainerId: NodeId; declSwitchId: NodeId; declCaseId: NodeId; initSeq: number;
  capturedInLoopInit?: boolean;
  isPerIter: boolean; isMutated: boolean; isCaptured: boolean; capturedBeforeInit: boolean;
  crossSwitchCase: boolean; needsTdzFlag: boolean; isBoxed: boolean;
  hoistBoxAllocToContainerTop: boolean; boxBind: BindingId; boxTy: LocalTypeId;
  /** The declaration (HK_LET) has no initializer */
  letWithoutInit: boolean;
  /** Separate lexical marker only for a deferred global with a possibly early write. */
  declarationMarker?: DefRef;
  /** Accessed in the declaring function before the declaration completes (not through a closure; tsc's TS2448 stops the direct form, this is the backstop): boxed, box built in the function root block */
  earlyInOwner: boolean;
  /**
   * Box content type: usually valueTy; unknown (Value box) for boxes born in TDZ (needsTdzFlag, holding the TDZ hole) and for declarations without initializer whose type has no undefined;
   * reads are narrowed to valueTy with a check.
   */
  boxInnerTy: LocalTypeId;
}

export interface RefEvent {
  readonly bindId: BindingId; readonly refOwnerId: number; readonly isWrite: boolean;
  readonly seq: number; readonly enclosingCaseMap: ReadonlyMap<NodeId, NodeId>;
  /** The TK_IDENT of the reference (for a write, the lvalue TK_IDENT): references needing a TDZ check are registered in tdzRefs by it */
  readonly node: NodeId;
}

export interface ThisEvent { readonly refOwnerId: number; readonly thisTypeId: LocalTypeId; }

// ---- 3. First half of T6ClosuresPass: function tree, capture / boxing analysis (entry and rewrite are in t6-closures.ts) ----

/** The functions declared directly in the clauses of a switch, in source order. */
export function switchFunctions(work: WorkSeg, switchId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  for (let i = 0; i < readHeadSliceLen(work, switchId); i++) {
    const clause = readHeadSliceAt(work, switchId, i);
    if (!work.is(clause, HK_CASE)) continue;
    for (let j = 0; j < readHeadSliceLen(work, clause); j++) {
      const st = readHeadSliceAt(work, clause, j);
      if (work.kindOf(st) === TK_FUNC_DECL) out.push(st);
    }
  }
  return out;
}

export abstract class T6CaptureAnalyze {
  protected readonly work: WorkSeg;
  protected readonly ed: HirEditor;
  protected readonly typeTable: TypeTable;
  protected readonly program: ProgramIndex | undefined;

  protected readonly owners: OwnerInfo[] = [];
  protected readonly ownerByAstNode = new Map<NodeId, OwnerInfo>();
  protected readonly ownerByDeclDef = new Map<DefRef, OwnerInfo>();
  protected readonly bindInfos = new Map<BindingId, BindInfo>();
  protected readonly defToBinds = new Map<DefRef, BindingId[]>();
  protected readonly hoistedBoxBindsByContainer = new Map<NodeId, BindingId[]>();
  protected readonly litClasses = new Map<DefRef, LitClassInfo>();

  protected readonly refEvents: RefEvent[] = [];
  /** Classic `for (let ...)` heads awaiting the capture-in-head decision (markLoopInitCaptures). */
  protected readonly loopInitProbes: { binds: BindInfo[]; ownerId: number; startSeq: number; endSeq: number }[] = [];
  protected readonly thisEvents: ThisEvent[] = [];
  /** References (TK_IDENT) that need a runtime TDZ check: reads and writes of module globals and of TDZ boxes; rewritten with FLAG_TDZ_CHECK */
  protected readonly tdzRefs = new Set<NodeId>();
  /**
   * References in tdzRefs to module globals / imported variables that are checked only because this module may be entered early (mayBeEnteredEarly): when the module is not in an import cycle they are
   * initialized (t(O) computed without early entry is after the declaration). They are also rewritten with FLAG_TDZ_EARLY, which release removes by the whole-program import graph.
   */
  protected readonly tdzEarlyRefs = new Set<NodeId>();
  private readonly transparentBlocks = new Set<NodeId>();
  /** First time in module top-level code that may run user code (T₀ in t6-tdz.ts) */
  protected moduleFirstEffect = NEVER_RUNS;
  /** Target declarations of direct calls / values taken (HK_CALL_DIRECT): the earliest time a top-level function declaration may run is computed from them */
  protected readonly directRefs: { readonly def: DefRef; readonly ownerId: number; readonly seq: number }[] = [];

  protected seqCounter = 1;
  protected synthCounter = 0;
  protected cachedVoidTy: LocalTypeId = NO_TYPE;
  protected cachedUnknownTy: LocalTypeId = NO_TYPE;
  protected cachedUndefTy: LocalTypeId = NO_TYPE;

  protected readonly langItem: T6ClosuresOptions["langItem"];

  constructor(work: WorkSeg, opts: T6ClosuresOptions) {
    this.work = work;
    this.ed = createHirEditor(work);
    this.program = opts.program;
    this.langItem = opts.langItem;

    this.typeTable = opts.types ?? work.types; // live table of the segment
    work.types = this.typeTable;
  }

  protected voidTy(): LocalTypeId {
    if (this.cachedVoidTy === NO_TYPE) this.cachedVoidTy = this.typeTable.internVoid();
    return this.cachedVoidTy;
  }
  protected unknownTy(): LocalTypeId {
    if (this.cachedUnknownTy === NO_TYPE) this.cachedUnknownTy = this.typeTable.internUnknown();
    return this.cachedUnknownTy;
  }
  protected undefTy(): LocalTypeId {
    if (this.cachedUndefTy === NO_TYPE) this.cachedUndefTy = this.typeTable.internUndefined();
    return this.cachedUndefTy;
  }
  protected validType(ty: LocalTypeId): LocalTypeId { return ty !== NO_TYPE ? ty : this.unknownTy(); }

  protected createOwner(
    parentId: number,
    isArrow: boolean,
    hasOwnThis: boolean,
    declDefRef: DefRef,
    declPathPrefix: string,
    astNode: NodeId,
  ): OwnerInfo {
    const id = this.owners.length;
    const info: OwnerInfo = {
      id, parentId, isArrow, hasOwnThis, declDefRef, declPathPrefix, astNode,
      paramBinds: [], selfNameBind: NO_BIND, selfNameUsed: false, rootBlock: NO_NODE,
      creationSeq: this.seqCounter++, captures: [], captureSlotMap: new Map<number, number>(), litClass: NO_DEF,
    };
    this.owners.push(info);
    if (astNode !== NO_NODE) this.ownerByAstNode.set(astNode, info);
    if (declDefRef !== NO_DEF) this.ownerByDeclDef.set(declDefRef, info);
    return info;
  }

  // ---- 3.3 First traversal: builds the function nesting tree, records local declaration order and cross-scope read/write/this events ----

  protected analyzeModuleAndDecls(): void {
    const work = this.work;
    const modOwner = this.createOwner(-1, false, false, NO_DEF, "", NO_NODE);
    const emptyCases = new Map<NodeId, NodeId>();

    // Literal class: members are the methods / accessors whose ownerDecl points at it (same rule as the assembly stage).
    const initialDeclCount = work.declCount;
    for (let dIdx = 0; dIdx < initialDeclCount; dIdx++) {
      const decl = work.getDecl(dIdx);
      if (decl.kind !== DECL_CLASS || (decl.flags & DECL_FLAG_LITERAL) === 0) continue;
      const ref = makeLocalDefRef(dIdx);
      this.litClasses.set(ref, {
        classDef: ref, classTy: decl.typeId, declPath: decl.declPath, siteOwnerId: -1, siteSeq: 0, siteCases: emptyCases, captures: [],
        fields: new Map(),
      });
    }

    // First create top-level Owners for the functions/methods/constructors/accessors already in SEC_DECLS with a bodyNode.
    for (let dIdx = 0; dIdx < initialDeclCount; dIdx++) {
      const decl = work.getDecl(dIdx);
      if (decl.bodyNode === NO_NODE) continue;
      const defRef = makeLocalDefRef(dIdx);
      const isFnLike =
        decl.kind === DECL_FUNC || decl.kind === DECL_METHOD || decl.kind === DECL_CTOR ||
        decl.kind === DECL_GETTER || decl.kind === DECL_SETTER;
      const fnOwner = this.createOwner(-1, false, isFnLike, defRef, decl.declPath, NO_NODE);
      if ((decl.kind === DECL_METHOD || decl.kind === DECL_GETTER || decl.kind === DECL_SETTER) && decl.ownerDecl !== NO_OWNER_DECL) {
        const owner = makeLocalDefRef(decl.ownerDecl);
        if (this.litClasses.has(owner)) fnOwner.litClass = owner;
      }

      // Bind the parameters of this SEC_DECLS function.
      const linkedBinds = this.defToBinds.get(defRef);
      if (linkedBinds !== undefined) {
        for (let i = 0; i < linkedBinds.length; i++) {
          const bId = linkedBinds[i]!;
          const bInfo = this.bindInfos.get(bId);
          if (bInfo !== undefined && bInfo.isParam) {
            bInfo.ownerId = fnOwner.id;
            bInfo.initSeq = this.seqCounter++;
            fnOwner.paramBinds.push(bId);
          }
        }
      }
    }

    // Traverse the top-level roots statement stream.
    for (let i = 0; i < work.rootCount(); i++) {
      const r = work.rootAt(i);
      if (r !== NO_NODE) {
        this.analyzeNode(r, modOwner, NO_NODE, NO_NODE, NO_NODE, emptyCases);
      }
    }

    // Traverse the other SEC_DECLS bodies (in-tree closures were analyzed with parameterInit in analyzeInTreeFnBody and are skipped).
    for (let dIdx = 0; dIdx < initialDeclCount; dIdx++) {
      const defRef = makeLocalDefRef(dIdx);
      const fnOwner = this.ownerByDeclDef.get(defRef);
      if (fnOwner === undefined || fnOwner.astNode !== NO_NODE) continue;
      const decl = work.getDecl(dIdx);
      if (decl.parameterInit !== NO_NODE) {
        if (work.kindOf(decl.parameterInit) === HK_BLOCK) fnOwner.rootBlock = decl.parameterInit;
        this.analyzeNode(decl.parameterInit, fnOwner, decl.parameterInit, NO_NODE, NO_NODE, emptyCases);
      }
      const body = decl.bodyNode;
      if (body !== NO_NODE) {
        if (fnOwner.rootBlock === NO_NODE && work.kindOf(body) === HK_BLOCK) fnOwner.rootBlock = body;
        this.analyzeNode(body, fnOwner, body, NO_NODE, NO_NODE, emptyCases);
      }
    }
  }

  protected resolveLocalFnBind(funcDef: DefRef, fnNode: NodeId): BindingId {
    const existing = this.defToBinds.get(funcDef);
    if (existing !== undefined) {
      for (let i = 0; i < existing.length; i++) {
        const cand = existing[i]!;
        const info = this.bindInfos.get(cand);
        if (info !== undefined && !info.isParam) {
          return cand;
        }
      }
    }
    const decl = this.work.getDecl(defRefIndex(funcDef));
    const fnTy = this.validType(decl.typeId !== NO_TYPE ? decl.typeId : this.work.typeOf(fnNode));
    const name = decl.name !== "" ? decl.name : `$fn${this.synthCounter++}`;
    const newBind = this.work.addBind(name, fnTy, BIND_CONST);
    this.bindInfos.set(newBind, {
      bindId: newBind, name, valueTy: fnTy, rawKindAndFlags: BIND_CONST, storage: "local", targetDef: funcDef,
      ownerId: OWNER_MODULE, isParam: false, isCatchParam: false, isHoistedLocalFunc: true, isFnExprSelfName: false,
      declContainerId: NO_NODE, declSwitchId: NO_NODE, declCaseId: NO_NODE, initSeq: 0,
      isPerIter: false, isMutated: false, isCaptured: false, capturedBeforeInit: false,
      crossSwitchCase: false, needsTdzFlag: false, isBoxed: false,
      hoistBoxAllocToContainerTop: false, boxBind: NO_BIND, boxTy: NO_TYPE, letWithoutInit: false, earlyInOwner: false, boxInnerTy: fnTy,
    });
    return newBind;
  }

  protected analyzeBlockLikeStmts(
    containerId: NodeId,
    stmts: readonly NodeId[],
    owner: OwnerInfo,
    switchId: NodeId,
    caseId: NodeId,
    enclosingCases: ReadonlyMap<NodeId, NodeId>,
  ): void {
    // 1) Pre-register all local TK_FUNC_DECL bindings hoisted to the block head and their creation stamps (before the later let/const of the block initialize).
    const localFuncStmts: NodeId[] = [];
    for (let i = 0; i < stmts.length; i++) {
      const st = stmts[i]!;
      if (this.work.kindOf(st) === TK_FUNC_DECL) {
        const funcDef = this.ensureDeclForFnNode(st, owner.declPathPrefix);
        const fnBind = this.resolveLocalFnBind(funcDef, st);
        const bInfo = this.bindInfos.get(fnBind)!;
        bInfo.storage = "local";
        bInfo.isHoistedLocalFunc = true;
        bInfo.ownerId = owner.id;
        bInfo.declContainerId = containerId;
        bInfo.declSwitchId = switchId;
        bInfo.declCaseId = caseId;
        bInfo.initSeq = this.seqCounter++;

        const fnDecl = this.work.getDecl(defRefIndex(funcDef));
        const childOwner = this.createOwner(
          owner.id,
          false,
          true,
          funcDef,
          fnDecl.declPath,
          st,
        );
        childOwner.creationSeq = bInfo.initSeq;
        localFuncStmts.push(st);
      }
    }

    // 2) Analyze the hoisted local function bodies (their creationSeq precedes the block's ordinary let/const, so forward captures are found exactly).
    for (let i = 0; i < localFuncStmts.length; i++) {
      this.analyzeInTreeFnBody(localFuncStmts[i]!, enclosingCases);
    }

    // 3) Analyze the other statements in source execution order (e.g. detects whether an HK_LOOP right after `for` initialization captures the loop variable during init).
    const seqAtEntry = this.seqCounter;
    let perIterBinds: BindInfo[] = [];
    for (let i = 0; i < stmts.length; i++) {
      const st = stmts[i]!;
      const sk = this.work.kindOf(st);
      if (sk === TK_FUNC_DECL) continue;

      if (sk === HK_LET) {
        const letNode = this.work.at(st, HK_LET);
        const bindId = readLetBinding(this.work, letNode);
        const initExpr = readLetInit(this.work, letNode);
        const bInfo = this.bindInfos.get(bindId);

        if (bInfo !== undefined && bInfo.storage === "local") {
          bInfo.ownerId = owner.id;
          bInfo.declContainerId = containerId;
          bInfo.declSwitchId = switchId;
          bInfo.declCaseId = caseId;
          // Note: analyze initExpr first (bInfo.initSeq is still 0, so a self reference in `const f = () => f()` is seen as capturedBeforeInit).
          if (initExpr !== NO_NODE) {
            this.analyzeNode(initExpr, owner, containerId, switchId, caseId, enclosingCases);
          }
          bInfo.initSeq = this.seqCounter++;
          bInfo.letWithoutInit = initExpr === NO_NODE;
          if (bInfo.isPerIter) perIterBinds.push(bInfo);
        } else {
          this.analyzeGlobalLet(bInfo, initExpr, owner, containerId, switchId, caseId, enclosingCases);
        }
        continue;
      }

      if (sk === HK_LOOP && perIterBinds.length > 0) {
        // Whether a closure / literal member created in the head captures the binding is decided after ALL bodies are analysed
        // (object / class literal members are analysed later, from SEC_DECLS): see markLoopInitCaptures.
        this.loopInitProbes.push({ binds: perIterBinds, ownerId: owner.id, startSeq: seqAtEntry, endSeq: this.seqCounter });
        perIterBinds = [];
      }

      this.analyzeNode(st, owner, containerId, switchId, caseId, enclosingCases);
    }
  }

  /** Not a local HK_LET: for module top-level globals, record when the declaration completes (module-level TDZ, t6-tdz.ts) */
  protected analyzeGlobalLet(
    bInfo: BindInfo | undefined,
    initExpr: NodeId,
    owner: OwnerInfo,
    containerId: NodeId,
    switchId: NodeId,
    caseId: NodeId,
    enclosingCases: ReadonlyMap<NodeId, NodeId>,
  ): void {
    if (initExpr !== NO_NODE) this.analyzeNode(initExpr, owner, containerId, switchId, caseId, enclosingCases);
    if (bInfo !== undefined && bInfo.storage === "global" && owner.id === OWNER_MODULE) {
      bInfo.initSeq = this.seqCounter++;
      bInfo.letWithoutInit = initExpr === NO_NODE;
    }
  }

  protected analyzeInTreeFnBody(fnNode: NodeId, enclosingCases: ReadonlyMap<NodeId, NodeId>): void {
    const work = this.work;
    const kind = work.kindOf(fnNode);
    const isArrow = kind === TK_ARROW_FN;
    const funcDef = this.ensureDeclForFnNode(fnNode, "");
    let fnOwner = this.ownerByAstNode.get(fnNode);
    if (fnOwner === undefined) {
      const fnDecl = work.getDecl(defRefIndex(funcDef));
      fnOwner = this.createOwner(OWNER_MODULE, isArrow, !isArrow, funcDef, fnDecl.declPath, fnNode);
    }

    // Named function expression `const g = function fact(n) { ... }`: recognize the self name `fact`, visible only in its own scope.
    if (kind === TK_FN_EXPR) {
      const linked = this.defToBinds.get(funcDef);
      if (linked !== undefined) {
        for (let i = 0; i < linked.length; i++) {
          const cand = linked[i]!;
          const bInfo = this.bindInfos.get(cand);
          if (
            bInfo !== undefined &&
            !bInfo.isParam &&
            !bInfo.isHoistedLocalFunc &&
            bInfo.declContainerId === NO_NODE &&
            (bInfo.rawKindAndFlags & 0xff) === BIND_CONST
          ) {
            bInfo.storage = "local";
            bInfo.isFnExprSelfName = true;
            bInfo.ownerId = fnOwner.id;
            bInfo.initSeq = this.seqCounter++;
            fnOwner.selfNameBind = cand;
            break;
          }
        }
      }
    }

    const sliceLen = readHeadSliceLen(work, fnNode);
    // Parameter bindings (slice[1..]) belong to the current fnOwner.
    for (let i = 1; i < sliceLen; i++) {
      const paramNode = readHeadSliceAt(work, fnNode, i);
      if (work.is(paramNode, TK_IDENT)) {
        const pBind = asBindingId(work.slotA(paramNode));
        const pInfo = this.bindInfos.get(pBind);
        if (pInfo !== undefined) {
          pInfo.storage = "local";
          pInfo.isParam = true;
          pInfo.ownerId = fnOwner.id;
          pInfo.initSeq = this.seqCounter++;
          fnOwner.paramBinds.push(pBind);
        }
      }
    }
    // Also parameters bound directly by SEC_BINDS.ownerOrDef but not listed in slice[1..].
    const linked = this.defToBinds.get(funcDef);
    if (linked !== undefined) {
      for (let i = 0; i < linked.length; i++) {
        const cand = linked[i]!;
        const pInfo = this.bindInfos.get(cand);
        if (pInfo !== undefined && pInfo.isParam && !fnOwner.paramBinds.includes(cand)) {
          pInfo.ownerId = fnOwner.id;
          pInfo.initSeq = this.seqCounter++;
          fnOwner.paramBinds.push(cand);
        }
      }
    }

    const init = work.getDecl(defRefIndex(funcDef)).parameterInit;
    if (init !== NO_NODE) {
      if (work.kindOf(init) === HK_BLOCK) fnOwner.rootBlock = init;
      this.analyzeNode(init, fnOwner, init, NO_NODE, NO_NODE, enclosingCases);
    }
    if (sliceLen >= 1) {
      const bodyNode = readHeadSliceAt(work, fnNode, 0);
      if (bodyNode !== NO_NODE) {
        if (fnOwner.rootBlock === NO_NODE && work.kindOf(bodyNode) === HK_BLOCK) fnOwner.rootBlock = bodyNode;
        this.analyzeNode(bodyNode, fnOwner, bodyNode, NO_NODE, NO_NODE, enclosingCases);
      }
    }
  }

  protected analyzeNode(
    id: NodeId,
    owner: OwnerInfo,
    containerId: NodeId,
    switchId: NodeId,
    caseId: NodeId,
    enclosingCases: ReadonlyMap<NodeId, NodeId>,
  ): void {
    if (id === NO_NODE) return;
    const work = this.work;
    const kind = work.kindOf(id);
    if (kind === NK_NONE) return;
    if (owner.id === OWNER_MODULE && this.moduleFirstEffect === NEVER_RUNS && !isModuleInert(work, this.typeTable, id)) {
      this.moduleFirstEffect = this.seqCounter++;
    }
    if (kind === HK_CALL_DIRECT || kind === HK_CLOSURE) this.directRefs.push({ def: asDefRef(work.slotA(id)), ownerId: owner.id, seq: this.seqCounter++ });

    if (kind === HK_TRY && (work.flagsOf(id) & FLAG_TRY_TRANSPARENT) !== 0) this.transparentBlocks.add(asNodeId(work.slotA(id)));

    switch (kind) {
      case HK_BLOCK: {
        const len = readSliceLen(work, id);
        const stmts: NodeId[] = [];
        for (let i = 0; i < len; i++) stmts.push(readSliceAt(work, id, i));
        const scope = this.transparentBlocks.has(id) ? containerId : id;
        this.analyzeBlockLikeStmts(scope, stmts, owner, NO_NODE, NO_NODE, enclosingCases);
        return;
      }

      case HK_BLOCK_EXPR: {
        const len = readHeadSliceLen(work, id);
        const stmts: NodeId[] = [];
        for (let i = 0; i < len; i++) stmts.push(readHeadSliceAt(work, id, i));
        this.analyzeBlockLikeStmts(id, stmts, owner, NO_NODE, NO_NODE, enclosingCases);
        const res = asNodeId(work.slotA(id));
        if (res !== NO_NODE) {
          this.analyzeNode(res, owner, id, NO_NODE, NO_NODE, enclosingCases);
        }
        return;
      }

      case HK_SWITCH: {
        const disc = asNodeId(work.slotA(id));
        if (disc !== NO_NODE) {
          this.analyzeNode(disc, owner, containerId, switchId, caseId, enclosingCases);
        }
        const caseLen = readHeadSliceLen(work, id);
        // The clauses are one scope: a function declared in any of them is made before the switch and belongs to no clause.
        const functions = switchFunctions(work, id);
        // detour-ok: a copy of the enclosing switches' clauses with this one added, as analyzeNode takes it
        if (functions.length > 0) this.analyzeBlockLikeStmts(id, functions, owner, NO_NODE, NO_NODE, new Map(enclosingCases).set(id, id));
        for (let i = 0; i < caseLen; i++) {
          const cNode = readHeadSliceAt(work, id, i);
          if (!work.is(cNode, HK_CASE)) continue;
          const nextCases = new Map<NodeId, NodeId>(enclosingCases);
          nextCases.set(id, cNode);
          const testExpr = asNodeId(work.slotA(cNode));
          if (testExpr !== NO_NODE) {
            this.analyzeNode(testExpr, owner, containerId, id, cNode, nextCases);
          }
          const sLen = readHeadSliceLen(work, cNode);
          const caseStmts: NodeId[] = [];
          for (let j = 0; j < sLen; j++) {
            const st = readHeadSliceAt(work, cNode, j);
            if (work.kindOf(st) !== TK_FUNC_DECL) caseStmts.push(st);
          }
          this.analyzeBlockLikeStmts(cNode, caseStmts, owner, id, cNode, nextCases);
        }
        return;
      }

      case HK_CATCH: {
        let paramBind = asBindingId(work.slotA(id));
        const paramPat = asNodeId(readStructSlot(work, id, 0));
        if (paramBind === NO_BIND && paramPat !== NO_NODE && work.is(paramPat, TK_IDENT)) {
          paramBind = asBindingId(work.slotA(paramPat));
        }
        if (paramBind !== NO_BIND) {
          const bInfo = this.bindInfos.get(paramBind);
          if (bInfo !== undefined) {
            bInfo.storage = "local";
            bInfo.isCatchParam = true;
            bInfo.ownerId = owner.id;
            bInfo.initSeq = this.seqCounter++;
          }
        }
        const catchBody = asNodeId(readStructSlot(work, id, 1));
        if (catchBody !== NO_NODE) {
          this.analyzeNode(catchBody, owner, catchBody, NO_NODE, NO_NODE, enclosingCases);
        }
        return;
      }

      case HK_LET: {
        const letNode = work.at(id, HK_LET);
        const bindId = readLetBinding(work, letNode);
        const initExpr = readLetInit(work, letNode);
        const bInfo = this.bindInfos.get(bindId);
        if (bInfo !== undefined && bInfo.storage === "local") {
          bInfo.ownerId = owner.id;
          bInfo.declContainerId = containerId;
          bInfo.declSwitchId = switchId;
          bInfo.declCaseId = caseId;
          if (initExpr !== NO_NODE) {
            this.analyzeNode(initExpr, owner, containerId, switchId, caseId, enclosingCases);
          }
          bInfo.initSeq = this.seqCounter++;
          bInfo.letWithoutInit = initExpr === NO_NODE;
        } else {
          this.analyzeGlobalLet(bInfo, initExpr, owner, containerId, switchId, caseId, enclosingCases);
        }
        return;
      }

      case HK_NEW_DIRECT: {
        forEachChild(work, id, (child) => {
          this.analyzeNode(child, owner, containerId, switchId, caseId, enclosingCases);
        });
        // Construction of a literal class: after argument evaluation, members can be called from here on.
        const lit = this.litClasses.get(asDefRef(work.slotA(id)));
        if (lit !== undefined) {
          const seq = this.seqCounter++;
          if (lit.siteOwnerId < 0) {
            lit.siteOwnerId = owner.id;
            lit.siteSeq = seq;
            lit.siteCases = enclosingCases;
          } else if (lit.siteOwnerId !== owner.id) {
            throw new Error(`t6-closures: literal class ${lit.declPath} is constructed in two functions`);
          }
        }
        return;
      }

      case TK_ARROW_FN:
      case TK_FN_EXPR: {
        const funcDef = this.ensureDeclForFnNode(id, owner.declPathPrefix);
        const fnDecl = work.getDecl(defRefIndex(funcDef));
        const isArrow = kind === TK_ARROW_FN;
        this.createOwner(owner.id, isArrow, !isArrow, funcDef, fnDecl.declPath, id);
        this.analyzeInTreeFnBody(id, enclosingCases);
        return;
      }

      case TK_FUNC_DECL: {
        // Tolerate a local function declaration in a single-statement slot (not in an HK_BLOCK).
        if (!this.ownerByAstNode.has(id)) {
          const funcDef = this.ensureDeclForFnNode(id, owner.declPathPrefix);
          const fnBind = this.resolveLocalFnBind(funcDef, id);
          const bInfo = this.bindInfos.get(fnBind)!;
          bInfo.storage = "local";
          bInfo.isHoistedLocalFunc = true;
          bInfo.ownerId = owner.id;
          bInfo.declContainerId = containerId;
          bInfo.initSeq = this.seqCounter++;
          const fnDecl = work.getDecl(defRefIndex(funcDef));
          const childOwner = this.createOwner(owner.id, false, true, funcDef, fnDecl.declPath, id);
          childOwner.creationSeq = bInfo.initSeq;
          this.analyzeInTreeFnBody(id, enclosingCases);
        }
        return;
      }

      case TK_ASSIGN: {
        const lhsRaw = asNodeId(work.slotA(id));
        const rhs = asNodeId(work.slotB(id));
        let lhs = lhsRaw;
        while (work.kindOf(lhs) === HK_CONVERT) {
          lhs = asNodeId(work.slotA(lhs));
        }
        if (work.kindOf(lhs) === TK_IDENT) {
          const bindId = asBindingId(work.slotA(lhs));
          this.recordBindRef(bindId, owner, true, enclosingCases, lhs);
        } else {
          this.analyzeNode(lhs, owner, containerId, switchId, caseId, enclosingCases);
        }
        this.analyzeNode(rhs, owner, containerId, switchId, caseId, enclosingCases);
        return;
      }

      case TK_IDENT: {
        const bindId = asBindingId(work.slotA(id));
        this.recordBindRef(bindId, owner, false, enclosingCases, id);
        return;
      }

      case HK_THIS: {
        if (owner.isArrow) {
          this.thisEvents.push({
            refOwnerId: owner.id,
            thisTypeId: this.validType(work.typeOf(id)),
          });
        }
        return;
      }

      default: {
        forEachChild(work, id, (child) => {
          this.analyzeNode(child, owner, containerId, switchId, caseId, enclosingCases);
        });
        return;
      }
    }
  }

  protected recordBindRef(
    bindId: BindingId,
    owner: OwnerInfo,
    isWrite: boolean,
    enclosingCases: ReadonlyMap<NodeId, NodeId>,
    node: NodeId,
  ): void {
    const bInfo = this.bindInfos.get(bindId);
    if (bInfo === undefined) return;
    if (isWrite) bInfo.isMutated = true;
    if (bInfo.isFnExprSelfName && owner.selfNameBind === bindId) {
      owner.selfNameUsed = true;
    }
    this.refEvents.push({
      bindId,
      refOwnerId: owner.id,
      isWrite,
      seq: this.seqCounter++,
      enclosingCaseMap: enclosingCases,
      node,
    });
  }

  // ---- 3.4 Solve cross-function capture slots, lexical this propagation of arrows and boxing decisions ----

  protected registerThisCapture(owner: OwnerInfo, thisTy: LocalTypeId): void {
    const existingSlot = owner.captureSlotMap.get(THIS_SLOT_KEY);
    if (existingSlot !== undefined) {
      const item = owner.captures[existingSlot];
      if (item !== undefined && item.kind === "this" && item.thisTypeId === NO_TYPE && thisTy !== NO_TYPE) {
        item.thisTypeId = thisTy;
      }
      return;
    }
    const slot = owner.captures.length;
    owner.captures.push({ kind: "this", thisTypeId: this.validType(thisTy) });
    owner.captureSlotMap.set(THIS_SLOT_KEY, slot);
  }

  protected registerBindCapture(owner: OwnerInfo, origBind: BindingId): void {
    if (owner.litClass !== NO_DEF) {
      const caps = this.litClasses.get(owner.litClass)!.captures;
      if (!caps.includes(origBind)) caps.push(origBind);
      return;
    }
    const key = origBind as number;
    if (owner.captureSlotMap.has(key)) return;
    const slot = owner.captures.length;
    owner.captures.push({ kind: "bind", origBind });
    owner.captureSlotMap.set(key, slot);
  }

  /**
   * References in literal class members (and functions nested in them): member bodies are analyzed from SEC_DECLS without switch clauses, so cross-case is judged by the clause of the construction site.
   */
  protected literalSiteCase(refOwnerId: number, switchId: NodeId): NodeId | undefined {
    for (let id = refOwnerId; id >= 0; ) {
      const o = this.owners[id]!;
      if (o.litClass !== NO_DEF) return this.litClasses.get(o.litClass)!.siteCases.get(switchId);
      id = o.parentId;
    }
    return undefined;
  }

  /** Outer function: for literal class members, the function holding the literal (-1 = none) */
  protected outerOwnerId(owner: OwnerInfo): number {
    return owner.litClass === NO_DEF ? owner.parentId : this.litClasses.get(owner.litClass)!.siteOwnerId;
  }

  /**
   * `capturedInLoopInit`: a closure or literal member CREATED before the loop test (the statements of the head, between the
   * start of the statement list and the loop) keeps the pre-copy cell of a per-iteration binding. Literal members are analysed
   * after the roots, so this runs once every body is known; their creationSeq is the literal's evaluation point (step 0).
   */
  protected markLoopInitCaptures(): void {
    if (this.loopInitProbes.length === 0) return;
    const byBind = new Map<BindingId, (typeof this.loopInitProbes)[number]>();
    for (const probe of this.loopInitProbes) for (const b of probe.binds) byBind.set(b.bindId, probe);
    for (let e = 0; e < this.refEvents.length; e++) {
      const ev = this.refEvents[e]!;
      const probe = byBind.get(ev.bindId);
      if (probe === undefined || ev.refOwnerId === probe.ownerId) continue;
      // The owner created directly inside the loop's owner (the head closure or literal member, however deeply nested the reference).
      let cur: OwnerInfo | undefined = this.owners[ev.refOwnerId];
      while (cur !== undefined && this.outerOwnerId(cur) !== probe.ownerId) cur = this.owners[this.outerOwnerId(cur)];
      if (cur === undefined) continue;
      if (cur.creationSeq >= probe.startSeq && cur.creationSeq < probe.endSeq) this.bindInfos.get(ev.bindId)!.capturedInLoopInit = true;
    }
  }

  protected deferred(info: BindInfo): boolean {
    return info.letWithoutInit && !info.isHoistedLocalFunc && !typeHasUndefined(this.typeTable, info.valueTy);
  }

  protected solveCapturesAndBoxing(): void {
    // 0) Literal class members can only be called after the literal is evaluated: forward captures (TDZ) are judged by that time.
    for (let i = 0; i < this.owners.length; i++) {
      const o = this.owners[i]!;
      if (o.litClass !== NO_DEF) o.creationSeq = this.litClasses.get(o.litClass)!.siteSeq;
    }

    this.markLoopInitCaptures();

    // 1) Lexical this of arrows: register up the chain of nested arrows to the nearest non-arrow host function.
    for (let i = 0; i < this.thisEvents.length; i++) {
      const ev = this.thisEvents[i]!;
      let curId = ev.refOwnerId;
      while (curId >= 0) {
        const cur = this.owners[curId]!;
        if (!cur.isArrow) break;
        this.registerThisCapture(cur, ev.thisTypeId);
        curId = cur.parentId;
      }
    }

    // 2) Cross-function capture and forward references of locals (TDZ / hoisted function declaration / recursive self reference / cross switch case); references not provably after initialization
    //    are recorded in tdzRefs (parameters, catch parameters, function expression self names and hoisted function declarations have values at scope start: no TDZ).
    for (let i = 0; i < this.refEvents.length; i++) {
      const ev = this.refEvents[i]!;
      const bInfo = this.bindInfos.get(ev.bindId);
      if (bInfo === undefined || bInfo.storage !== "local") continue;
      const noTdz = bInfo.isCatchParam || bInfo.isFnExprSelfName || bInfo.isHoistedLocalFunc;
      let early = false;

      if (bInfo.declSwitchId !== NO_NODE && bInfo.declCaseId !== NO_NODE) {
        const refCase = ev.enclosingCaseMap.get(bInfo.declSwitchId) ?? this.literalSiteCase(ev.refOwnerId, bInfo.declSwitchId);
        if (refCase !== undefined && refCase !== bInfo.declCaseId) {
          bInfo.crossSwitchCase = true;
          early = true;
        }
      }

      if (ev.refOwnerId === bInfo.ownerId) {
        if (bInfo.initSeq === 0 || ev.seq < bInfo.initSeq) {
          early = true;
          if (!noTdz) bInfo.earlyInOwner = true;
        }
        if (early && !noTdz) this.tdzRefs.add(ev.node);
        continue;
      }

      // Propagate up the outer function chain until bInfo.ownerId.
      let curId = ev.refOwnerId;
      let directChildOfDeclOwner: OwnerInfo | undefined;
      const chain: OwnerInfo[] = [];
      while (curId >= 0 && curId !== bInfo.ownerId) {
        const cur = this.owners[curId]!;
        chain.push(cur);
        directChildOfDeclOwner = cur;
        curId = this.outerOwnerId(cur);
      }
      if (curId !== bInfo.ownerId) {
        if (early && !noTdz) this.tdzRefs.add(ev.node);
        continue;
      }

      bInfo.isCaptured = true;
      for (let c = 0; c < chain.length; c++) {
        this.registerBindCapture(chain[c]!, ev.bindId);
      }

      if (
        directChildOfDeclOwner !== undefined &&
        !bInfo.isCatchParam &&
        !bInfo.isFnExprSelfName &&
        (bInfo.initSeq === 0 || directChildOfDeclOwner.creationSeq < bInfo.initSeq)
      ) {
        bInfo.capturedBeforeInit = true;
        early = true;
      }
      if (early && !noTdz) this.tdzRefs.add(ev.node);
    }

    // 3) Boxing decisions, TY_BOX(T) interning and SEC_BINDS flag write-back.
    for (const bInfo of this.bindInfos.values()) {
      if (bInfo.storage !== "local") continue;

      if (bInfo.isFnExprSelfName) {
        const fnOwner = this.owners[bInfo.ownerId];
        if (fnOwner !== undefined && (fnOwner.selfNameUsed || bInfo.isCaptured)) {
          // HK_CLOSURE writes the closure itself into this capture slot.
          this.registerBindCapture(fnOwner, bInfo.bindId);
        }
      } else if (
        // A per-iteration head binding that nothing ever writes (head, test, update, body, closures) holds the same value in every
        // iteration copy, so captures read it by value and the rotating box is skipped. Any write, and any forward capture (TDZ), keeps it.
        (bInfo.isCaptured && (bInfo.isMutated || bInfo.capturedBeforeInit || this.deferred(bInfo))) ||
        bInfo.crossSwitchCase || bInfo.earlyInOwner
      ) {
        bInfo.isBoxed = true;
      }

      if (bInfo.isBoxed) {
        const declOwner = this.owners[bInfo.ownerId];
        if (bInfo.earlyInOwner && declOwner !== undefined && (declOwner.rootBlock !== NO_NODE || declOwner.id === OWNER_MODULE)) {
          // An access before the declaration in the same function can be in any block (default values, the iterated expression of for-of, ...): the box is built at the head of the root block, which dominates the function.
          bInfo.hoistBoxAllocToContainerTop = true;
          this.addHoistedBoxToContainer(declOwner.rootBlock, bInfo.bindId);
        } else if (bInfo.crossSwitchCase && bInfo.declSwitchId !== NO_NODE) {
          bInfo.hoistBoxAllocToContainerTop = true;
          this.addHoistedBoxToContainer(bInfo.declSwitchId, bInfo.bindId);
        } else if ((bInfo.capturedBeforeInit || bInfo.earlyInOwner) && !bInfo.isHoistedLocalFunc && bInfo.declContainerId !== NO_NODE) {
          bInfo.hoistBoxAllocToContainerTop = true;
          this.addHoistedBoxToContainer(bInfo.declContainerId, bInfo.bindId);
        }
      }
      // A box built before the declaration (block head / before switch) is born in TDZ: it holds the TDZ hole and reads and writes in tdzRefs check it. A hoisted function declaration
      // is written into its box at the block head: no TDZ.
      bInfo.needsTdzFlag = bInfo.isBoxed && bInfo.hoistBoxAllocToContainerTop && !bInfo.isHoistedLocalFunc;

      let nextFlags = bInfo.rawKindAndFlags;
      if (bInfo.isCaptured) nextFlags |= BIND_FLAG_CAPTURED;
      if (bInfo.isMutated) nextFlags |= BIND_FLAG_MUTATED;
      if (bInfo.isPerIter) nextFlags |= BIND_FLAG_PER_ITER;
      if (bInfo.needsTdzFlag) nextFlags |= BIND_FLAG_TDZ;
      if (bInfo.isBoxed) nextFlags |= BIND_FLAG_BOXED;
      if (nextFlags !== bInfo.rawKindAndFlags) {
        this.work.setBindFlags(bInfo.bindId, nextFlags);
      }

      if (bInfo.isCaptured && !bInfo.isBoxed) {
      }

      if (bInfo.isBoxed) {
        // TDZ boxes hold the hole and deferred declarations (no initializer, type without undefined) first hold undefined: neither fits a box represented by valueTy, so they are Value boxes.
        const valueBox = bInfo.needsTdzFlag || this.deferred(bInfo);
        bInfo.boxInnerTy = valueBox ? this.unknownTy() : bInfo.valueTy;
        const boxTy = this.typeTable.internBox(bInfo.boxInnerTy);
        const boxFlags =
          BIND_LET |
          BIND_FLAG_BOXED |
          (bInfo.isCaptured ? BIND_FLAG_CAPTURED : 0) |
          (bInfo.isMutated ? BIND_FLAG_MUTATED : 0) |
          (bInfo.isPerIter ? BIND_FLAG_PER_ITER : 0) |
          (bInfo.needsTdzFlag ? BIND_FLAG_TDZ : 0);
        const boxBind = this.work.addBind(`${bInfo.name}$box`, boxTy, boxFlags);
        bInfo.boxTy = boxTy;
        bInfo.boxBind = boxBind;
      }
    }

    // 3') Module-level TDZ: which global reads and writes to check (t6-tdz.ts).
    this.solveModuleTdz();

    // 4) Hidden capture fields of literal classes.
    this.declareLiteralCaptureFields();
  }

  /** Records in tdzRefs the reads and writes of module globals (and imported variables) not provably after initialization (rules of t6-tdz.ts) */
  protected solveModuleTdz(): void {
    const work = this.work;
    const enteredEarly = mayBeEnteredEarly(work);
    // Top-level function declarations (bodies with a module-level function binding) and references to them.
    const topFuncOwner = new Map<DefRef, number>();
    for (const bInfo of this.bindInfos.values()) {
      if (bInfo.storage !== "top_func") continue;
      const o = this.ownerByDeclDef.get(bInfo.targetDef);
      if (o !== undefined && o.astNode === NO_NODE && o.litClass === NO_DEF) topFuncOwner.set(bInfo.targetDef, o.id);
    }
    const funcRefs = new Map<number, TdzFuncRef[]>();
    const addRef = (def: DefRef, ownerId: number, seq: number): void => {
      const fid = topFuncOwner.get(def);
      if (fid === undefined) return;
      let list = funcRefs.get(fid);
      if (list === undefined) funcRefs.set(fid, (list = []));
      list.push({ ownerId, seq });
    };
    for (let i = 0; i < this.directRefs.length; i++) {
      const r = this.directRefs[i]!;
      addRef(r.def, r.ownerId, r.seq);
    }
    // Top-level functions with @reflect can be called through reflection without a static reference: they may run from the first point that can run user code.
    for (const def of topFuncOwner.keys()) {
      if ((work.getDecl(defRefIndex(def)).flags & DECL_FLAG_REFLECT) !== 0) addRef(def, OWNER_MODULE, this.moduleFirstEffect);
    }
    for (let i = 0; i < this.refEvents.length; i++) {
      const ev = this.refEvents[i]!;
      const bInfo = this.bindInfos.get(ev.bindId);
      if (bInfo !== undefined && bInfo.storage === "top_func") addRef(bInfo.targetDef, ev.refOwnerId, ev.seq);
    }
    const tdzOwners: TdzOwner[] = this.owners.map((o) => ({
      id: o.id,
      outerId: o.litClass !== NO_DEF ? -1 : o.parentId,
      creationSeq: o.astNode !== NO_NODE ? o.creationSeq : -1,
      isTopFunc: o.astNode === NO_NODE && topFuncOwner.get(o.declDefRef) === o.id,
    }));
    const runTimes = ownerRunTimes(tdzOwners, OWNER_MODULE, this.moduleFirstEffect, enteredEarly, funcRefs);
    const lateTimes = enteredEarly ? ownerRunTimes(tdzOwners, OWNER_MODULE, this.moduleFirstEffect, false, funcRefs) : runTimes;

    for (let i = 0; i < this.refEvents.length; i++) {
      const ev = this.refEvents[i]!;
      const bInfo = this.bindInfos.get(ev.bindId);
      if (bInfo === undefined || bInfo.storage !== "global") continue;
      if (isImportedVariable(work, bInfo.targetDef)) {
        if (enteredEarly) {
          this.tdzRefs.add(ev.node);
          this.tdzEarlyRefs.add(ev.node);
        }
        continue;
      }
      if (!isModuleGlobal(work, bInfo.targetDef)) continue;
      const deferred = this.deferred(bInfo) || (bInfo.rawKindAndFlags & BIND_FLAG_TDZ) !== 0;
      if (deferred && !ev.isWrite) {
        this.tdzRefs.add(ev.node);
        continue;
      }
      const initSeq = bInfo.initSeq === 0 ? NEVER_RUNS : bInfo.initSeq;
      const acc = { ownerId: ev.refOwnerId, seq: ev.seq };
      if (globalAccessNeedsCheck(acc, OWNER_MODULE, initSeq, runTimes)) {
        if (deferred && bInfo.declarationMarker === undefined) {
          bInfo.declarationMarker = work.addDecl(`$declared.${bInfo.bindId}`, bInfo.name, DECL_GLOBAL, this.typeTable.internBoolean());
        }
        this.tdzRefs.add(ev.node);
        if (!globalAccessNeedsCheck(acc, OWNER_MODULE, initSeq, lateTimes)) this.tdzEarlyRefs.add(ev.node);
      }
    }
  }

  /** Hidden capture fields of literal classes (after boxes are decided): `<class>.$cap$x: T` or `<class>.$box$x: Box<T>`, DECL_FIELD + DECL_FLAG_PRIVATE */
  protected declareLiteralCaptureFields(): void {
    for (const lit of this.litClasses.values()) {
      if (lit.captures.length === 0) continue;
      if (lit.siteOwnerId < 0) throw new Error(`t6-closures: literal class ${lit.declPath} captures locals but its construction was not found`);
      const used = new Set<string>();
      for (let i = 0; i < lit.captures.length; i++) {
        const bInfo = this.bindInfos.get(lit.captures[i]!)!;
        const base = `${bInfo.isBoxed ? "$box$" : "$cap$"}${bInfo.name}`;
        let name = base;
        for (let k = 2; used.has(name) || declPathTaken(this.work, `${lit.declPath}.${name}`); k++) name = `${base}$${k}`;
        used.add(name);
        this.work.addDecl(
          `${lit.declPath}.${name}`, name, DECL_FIELD, bInfo.isBoxed ? bInfo.boxTy : bInfo.valueTy, DECL_FLAG_PRIVATE, NO_NODE,
          defRefIndex(lit.classDef),
        );
        lit.fields.set(bInfo.bindId, this.work.internStr(name));
      }
    }
  }

  protected addHoistedBoxToContainer(containerId: NodeId, origBind: BindingId): void {
    let list = this.hoistedBoxBindsByContainer.get(containerId);
    if (list === undefined) {
      list = [];
      this.hoistedBoxBindsByContainer.set(containerId, list);
    }
    if (!list.includes(origBind)) list.push(origBind);
  }

  /** t6-closures registers a function value as a declaration (closure body declarations are emitted by the rewrite half) */
  protected abstract ensureDeclForFnNode(fnNode: NodeId, outerPrefix: string): DefRef;
}
