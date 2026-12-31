import { HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_STR, HK_LIT_NULL } from "../../../hir/schema.ts";
// @typelith/compiler/fe t6-classes pass (class member merging, @static_init synthesis, the @new factory for classes as values, and dynamic TK_NEW removal)
// 1) instance field initializers are injected into the constructor body in SEC_DECLS in source declaration order (a default constructor is synthesized without an explicit one; base classes at entry, derived classes right after HK_SUPER_CTOR);
// 2) static field initializers and static {} blocks merge in source order into @static_init, and TK_CLASS_DECL becomes HK_EXPR_STMT(HK_CALL_DIRECT(@static_init)) or an empty HK_BLOCK([]);
// 3) classes as values (class name references in value position and TK_CLASS_EXPR) synthesize one @new factory on demand (args...) => HK_NEW_DIRECT(ClassDef, args)
//    (`C` in `x instanceof C` is not a value position: written as HK_INSTANCEOF(x, C)),
//    a TK_CLASS_EXPR with static initialization is wrapped in HK_BLOCK_EXPR that runs @static_init and then yields the @new closure;
// 4) TK_NEW of a dynamic class value becomes HK_CALL_CLOSURE.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_DEF, NO_NODE, NO_TYPE,
  asBindingId, asDefRef, asExprId, asNodeId, asStmtId, asStrId, makeDefKey, splitDefKey, splitModuleKey,
  type BindingId, type DefKey, type DefRef, type ExprId, type LocalTypeId, type NodeId, type StmtId,
} from "../../../hir/ids.ts";
import {
  withNodeOrigin,
  cloneHirSubtree,
  createHirEditor,
  forEachChild,
  inferExprType,
  mapChildrenInPlace,
  createTirBuilder,
  readCallArgAt,
  readCallArgCount,
  readCallRecvMember,
  readCallTypeArgAt,
  readCallTypeArgCount,
  readHeadSliceAt,
  readHeadSliceLen,
  readSliceAt,
  readSliceLen,
  type HirEditor,
  type TirNodeBuilder,
} from "../../../hir/tree/ops.ts";
import {
  AOP_ASSIGN,
  BOP_INSTANCEOF,
  FLAG_SUPER_FRESH, FLAG_THIS_CLASS, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY,
  HK_BINARY,
  HK_BLOCK, HK_BLOCK_EXPR, HK_CASE, HK_CATCH,
  HK_EXPR_STMT,
  HK_CALL_DIRECT, HK_GLOBAL_SET, HK_NEW_DIRECT, TK_VAR_STMT,
  HK_GLOBAL_GET, HK_RETURN, HK_BREAK, HK_LIT_UNDEF, UOP_NOT,
  HK_COND, HK_IF, HK_LOOP,
  HK_OBJ_ACCESSOR,
  HK_OBJ_PROP,
  HK_SEQ,
  HK_SUPER_CTOR,
  HK_THIS, HK_TRY,
  NK_NONE,
  FLAG_CALL_SPREAD,
  TK_ARROW_FN, TK_CLASS_DECL,
  TK_CLASS_EXPR,
  TK_DO_WHILE,
  TK_FN_EXPR,
  TK_FOR,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_NEW,
  TK_WHILE,
  VAR_CONST,
  VAR_LET,
  type NodeKind,
} from "../../../hir/schema.ts";
import {
  BIND_CLASS,
  BIND_PARAM,
  BIND_TEMP,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_GLOBAL,
  IMP_CLASS, IMP_FUNC, IMP_VALUE,
  BIND_IMPORT, DECL_FLAG_ANONYMOUS, DECL_FLAG_HIDDEN, DECL_FLAG_LITERAL,
  NO_OWNER_DECL,
  defRefIndex,
  isImportDefRef,
  isLocalDefRef,
  makeImportDefRef,
  makeLocalDefRef,
  type WorkSeg,
  DECL_FIELD,
  DECL_FLAG_AMBIENT,
  DECL_FLAG_STATIC,
} from "../../../hir/tree/segment.ts";
import {
  TY_CLASS,
  TY_FUNC,
  TY_OBJECT,
  OBJ_FLAG_CLASS_CTOR,
  TypeTable,
  type FuncParamInput,
  type FuncSig,
  type FuncTypeParam,
} from "../../../hir/types/types.ts";
import { DECL_SUPER, NO_GLOBAL_DECL, type GlobalDeclEntry } from "../../assemble/decls.ts";
import type { ProgramIndex } from "../../assemble/program.ts";
import { isModuleInert, mayBeEnteredEarly } from "./t6-tdz.ts";
import { stdLibKey, type StdIndex } from "../../assemble/stdlib.ts";
import { ForeignTypeImporter } from "../../assemble/type-import.ts";
import { canDelayRead } from "../../shared/eval-order.ts";
import { makeLangCall, type LangCall, type LangItemLookup } from "../t5/t5-lang.ts";
import { INTR_SAME_CLASS, LANG_THROW_REFERENCE_ERROR } from "../t5/t5-libbind.ts";

// ---- 1. Public options and statistics interfaces ----

export interface T6ClassesOptions {
  readonly stdIndex?: StdIndex | undefined;
  /** Type table of the segment (default work.types) */
  readonly types?: TypeTable | undefined;
  /** Optional read-only whole-program skeleton (for cross-module base lookup and recognizing imported classes) */
  readonly program?: ProgramIndex | undefined;
  /** std language items (repeated super(...) throws ReferenceError); undefined for programs without std (front-end-only unit tests) */
  readonly langItem?: LangItemLookup | undefined;
}

// ---- 2. Internal class metadata and helpers ----

// A namespace can read an exported class before its declaration, including while static initializers run.
function classReadyPath(declPath: string): string { return `@declared.${declPath}`; }

interface LocalClassMeta {
  ready?: DefRef;
  readonly classDefRef: DefRef;
  readonly declIndex: number;
  readonly declPath: string;
  readonly name: string;
  readonly defKey: DefKey;
  instanceTypeId: LocalTypeId;
  hasSuper: boolean;
  superDefRef: DefRef;
  ctorDefRef: DefRef;
  staticInitDefRef: DefRef;
  inlineStatic?: StmtId;
  processedClassNode: boolean;
  readonly staticFieldsByName: Map<string, DefRef>;
  /** Instance field name → its DECL_FIELD */
  readonly instanceFieldsByName: Map<string, DefRef>;
}

/** A synthesized binding (WorkSeg.allocTemp). */
type SynthBind = ReturnType<WorkSeg["allocTemp"]>;

/** Loops: a super(...) in one may run more than once and needs the `this` bound guard (TS2337 keeps super(...) out of nested arrow functions). */
const REPEATING_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([HK_LOOP, TK_WHILE, TK_DO_WHILE, TK_FOR, TK_FOR_OF, TK_FOR_IN]);

interface SuperScan {
  returns: boolean;
  /** A super(...) is in a try statement. */
  tried: boolean;
  /** The arrow functions so far that read `this`, and those of them before the end of the last super(...). */
  readonly arrows: NodeId[];
  early: readonly NodeId[];
}

interface CtorSignaturePlan {
  readonly typeParams: readonly FuncTypeParam<LocalTypeId>[];
  readonly params: readonly FuncParamInput<LocalTypeId>[];
  readonly instanceTypeId: LocalTypeId;
}

// ---- 3. Core of T6ClassesPass ----

class T6ClassesPass {
  private readonly work: WorkSeg;
  private readonly ed: HirEditor;
  private readonly tb: TirNodeBuilder;
  private readonly langItem: LangItemLookup | undefined;
  private langCallFn: LangCall | undefined;
  private readonly typeTable: TypeTable;
  private readonly program: ProgramIndex | undefined;
  private readonly stdIndex: StdIndex | undefined;

  private readonly classMetaByKey = new Map<DefKey, LocalClassMeta>();
  private readonly foreignTypes: ForeignTypeImporter | undefined;
  private readonly classMetaByDef = new Map<DefRef, LocalClassMeta>();
  /** While rewriting a class's @static_init body: that class (`this` there is the class value); NO_DEF otherwise. */
  private staticThisClass: DefRef = NO_DEF;
  private readonly classBindToDef = new Map<BindingId, DefRef>();
  /** Class declaration key → its `@new` factory (one class can have two import records under different public names) */
  private readonly newFactoryByClass = new Map<DefKey, DefRef>(); // detour-ok: a class may be reached through two import rows

  private synthSeq = 0;
  private cachedVoidTy: LocalTypeId = NO_TYPE;
  private cachedUnknownTy: LocalTypeId = NO_TYPE;


  constructor(work: WorkSeg, opts: T6ClassesOptions) {
    this.work = work;
    this.ed = createHirEditor(work);
    this.tb = createTirBuilder(work);
    this.langItem = opts.langItem;
    this.program = opts.program;
    this.stdIndex = opts.stdIndex;

    this.typeTable = opts.types ?? work.types; // live table of the segment
    work.types = this.typeTable;
    this.foreignTypes = this.program === undefined ? undefined : new ForeignTypeImporter(this.program, this.typeTable);
  }

  /** A class that may be used before its declaration completed, by its declaration's index: the root that declares it and the check's flags. */
  private readonly tdzClasses = new Map<number, { readonly root: number; readonly flags: number }>();
  private enteredEarly = false;
  private readonly rewrittenParamInits = new Set<number>();
  /** While rewriting: the root being rewritten (-1: a function body, which may run at any time) and the class that owns it. */
  private rootIndex = -1;
  private insideClass = -1;

  /**
   * Only user code that runs before a class declaration completes can reach the class too early. A top-level class with no
   * such code before it needs no check anywhere; std has none.
   */
  private findTdzClasses(): void {
    const work = this.work;
    if (splitModuleKey(work.moduleKey).pkg === "std") return;
    // Code that only another module could have run first (an import cycle) is checked with FLAG_TDZ_EARLY, which release
    // drops when the module is in no cycle, as for variables.
    const early = this.enteredEarly = mayBeEnteredEarly(work);
    let ran = false;
    const inert = (id: NodeId): boolean => {
      const kind = work.kindOf(id);
      if (kind === TK_FUNC_DECL || kind === TK_ARROW_FN || kind === TK_FN_EXPR) return true;
      if (kind !== TK_VAR_STMT && !isModuleInert(work, this.typeTable, id)) return false;
      let all = true;
      forEachChild(work, id, (c) => { all &&= inert(c); });
      return all;
    };
    for (let i = 0; i < work.rootCount(); i++) {
      const root = work.rootAt(i);
      if (root === NO_NODE) continue;
      if (work.kindOf(root) !== TK_CLASS_DECL) {
        ran ||= !inert(root);
        continue;
      }
      const meta = this.metaOfNode(root);
      // The class of an object literal stands after the code that uses it, and has no name to use too early.
      if ((work.getDecl(meta.declIndex).flags & DECL_FLAG_LITERAL) !== 0) continue;
      if (ran || early) {
        this.tdzClasses.set(meta.declIndex, { root: i, flags: ran ? FLAG_TDZ_CHECK : FLAG_TDZ_CHECK | FLAG_TDZ_EARLY });
        meta.ready ??= work.addDecl(classReadyPath(meta.declPath), meta.name, DECL_GLOBAL, this.unknownTy(), DECL_FLAG_HIDDEN);
      }
      ran ||= meta.inlineStatic !== undefined || meta.staticInitDefRef !== NO_DEF;
    }
    const ensureCheckedReady = (id: NodeId): void => {
      if (id === NO_NODE) return;
      const k = work.kindOf(id);
      if ((k === HK_GLOBAL_GET || k === HK_NEW_DIRECT) && (work.flagsOf(id) & FLAG_TDZ_CHECK) !== 0) {
        const ref = asDefRef(work.slotA(id));
        if (isLocalDefRef(ref)) {
          const meta = this.classMetaByDef.get(ref);
          if (meta !== undefined && (work.getDecl(meta.declIndex).flags & DECL_FLAG_AMBIENT) === 0) {
            meta.ready ??= work.addDecl(classReadyPath(meta.declPath), meta.name, DECL_GLOBAL, this.unknownTy(), DECL_FLAG_HIDDEN);
          }
        }
      }
      forEachChild(work, id, ensureCheckedReady);
    };
    for (let i = 0; i < work.rootCount(); i++) ensureCheckedReady(work.rootAt(i));
    for (let dIdx = 0; dIdx < work.declCount; dIdx++) {
      const d = work.getDecl(dIdx);
      ensureCheckedReady(d.parameterInit);
      ensureCheckedReady(d.bodyNode);
    }
  }

  /** The class of `tdzClasses` this node uses (constructs, names, or reads a static member of), where it may be too early. */
  private earlyClassUse(id: NodeId): { readonly ready: DefRef; readonly flags: number } | undefined {
    if (id === NO_NODE || (this.tdzClasses.size === 0 && !this.enteredEarly)) return undefined;
    const work = this.work, kind = work.kindOf(id);
    let ref: DefRef = NO_DEF;
    if (kind === HK_NEW_DIRECT || kind === HK_CALL_DIRECT || kind === HK_GLOBAL_GET) ref = asDefRef(work.slotA(id));
    else if (kind === HK_GLOBAL_SET) ref = asDefRef(work.slotB(id));
    else if (kind === TK_IDENT) ref = this.staticClassDefOfExpr(id);
    else if (kind === HK_BINARY && work.flagsOf(id) === BOP_INSTANCEOF) ref = this.staticClassDefOfExpr(asNodeId(work.slotB(id)));
    // t5 has flagged the class of a namespace import; its check is the guard of the class value.
    if (isImportDefRef(ref) && kind !== HK_BINARY && (work.flagsOf(id) & FLAG_TDZ_CHECK) !== 0) return undefined;
    return this.earlyClass(ref);
  }

  /** The slot to check where a class, or a static member of one, is used by its declaration. */
  private earlyClass(ref: DefRef): { readonly ready: DefRef; readonly flags: number } | undefined {
    const work = this.work;
    if (ref === NO_DEF) return undefined;
    if (isImportDefRef(ref)) return this.importedClassUse(ref);
    if (!isLocalDefRef(ref)) return undefined;
    let cls = defRefIndex(ref);
    const decl = work.getDecl(cls);
    if (decl.kind !== DECL_CLASS) {
      // a static member; a `new` names the class itself
      if (decl.ownerDecl === NO_OWNER_DECL || (decl.kind !== DECL_GLOBAL && (decl.flags & DECL_FLAG_STATIC) === 0)) return undefined;
      cls = decl.ownerDecl;
    }
    const found = this.tdzClasses.get(cls);
    if (found === undefined || this.rootIndex >= found.root || this.insideClass === cls) return undefined;
    return { ready: this.classMetaByDef.get(makeLocalDefRef(cls))!.ready!, flags: found.flags };
  }

  /**
   * A class of another module, named or used through a static member: in an import cycle the module may not have run yet. Every exported class has the slot (indexDeclaredClassesAndBinds),
   * and release drops the check when the program has no such cycle, as for imported variables. std imports no other package.
   */
  private importedClassUse(ref: DefRef): { readonly ready: DefRef; readonly flags: number } | undefined {
    const decls = this.program?.decls;
    if (decls === undefined || !this.enteredEarly) return undefined;
    let decl = decls.resolveAndGet(this.work.resolveDefKey(ref));
    if (decl !== undefined && decl.kind !== DECL_CLASS) {
      const isStatic = decl.kind === DECL_GLOBAL || (decl.flags & DECL_FLAG_STATIC) !== 0;
      decl = isStatic && (decl.ownerId as number) !== (NO_GLOBAL_DECL as number) ? decls.getDecl(decl.ownerId) : undefined;
    }
    if (decl?.kind !== DECL_CLASS || (decl.flags & (DECL_FLAG_AMBIENT | DECL_FLAG_LITERAL)) !== 0 || decl.moduleKey === this.work.moduleKey ||
        splitModuleKey(decl.moduleKey).pkg === "std" || !this.exportedClass(decl)) return undefined;
    let ready = this.importedReady.get(decl.id as number);
    if (ready === undefined) {
      ready = this.work.addImport(decl.moduleKey, classReadyPath(decl.declPath), IMP_VALUE, this.unknownTy());
      this.work.addBind(decl.name, this.unknownTy(), BIND_IMPORT, ready as number); // the name in the message of the check
      this.importedReady.set(decl.id as number, ready);
    }
    return { ready, flags: FLAG_TDZ_CHECK | FLAG_TDZ_EARLY };
  }

  private readonly importedReady = new Map<number, DefRef>(); // detour-ok: the slots this module imports, by class
  private readonly exportedClasses = new Map<number, boolean>(); // detour-ok: memo of the export lookup, per class used by this module

  /** An exported class itself; its parent, whose static member was named through it, need not be exported and has no slot then. */
  private exportedClass(decl: GlobalDeclEntry): boolean {
    let known = this.exportedClasses.get(decl.id as number);
    if (known === undefined) {
      const decls = this.program!.decls;
      known = decls.moduleExportNames(decl.moduleKey).some((name) => decls.resolveExport(decl.moduleKey, name) === decl.id);
      this.exportedClasses.set(decl.id as number, known);
    }
    return known;
  }

  /** The slot holds undefined until the declaration completes. Test its truthiness without unboxing it as a boolean. */
  private readyCheck(ready: DefRef, name: string): StmtId {
    const missing = this.ed.unary(this.typeTable.internBoolean(), UOP_NOT, this.ed.globalGet(this.unknownTy(), ready));
    const msg = this.ed.litStr(this.typeTable.internString(), `Cannot access '${name}' before initialization`);
    return this.ed.ifStmt(missing, this.referenceError(msg));
  }

  private rewriteNode(id: NodeId): NodeId {
    const early = this.earlyClassUse(id);
    const out = this.lowerNode(id);
    if (early === undefined) return out;
    const expr = asExprId(out);
    // The variables' check (backend `tdz.check`): the read throws until the declaration has written the slot.
    return withNodeOrigin(this.work, out, () => this.ed.blockExpr(this.work.typeOf(out),
      [this.ed.exprStmt(this.ed.globalGet(this.unknownTy(), early.ready, early.flags))], expr));
  }

  run(): void {
    this.indexDeclaredClassesAndBinds();
    this.discoverAndPrepareClassNodes();
    this.findTdzClasses();

    // Rewrite the top-level roots and all SEC_DECLS bodies (including class value references and TK_NEW in the merged constructor and @static_init bodies).
    const rCount = this.work.rootCount();
    if (rCount > 0) {
      const nextRoots: NodeId[] = [];
      for (let i = 0; i < rCount; i++) {
        const r = this.work.rootAt(i);
        this.rootIndex = this.work.kindOf(r) === TK_FUNC_DECL ? -1 : i;
        if (r !== NO_NODE) nextRoots.push(this.rewriteNode(r));
      }
      this.work.setRoots(nextRoots);
    }

    // `this` in an @static_init body is the class value of that class (static field initializers and static {} blocks).
    const staticInitClass = new Map<number, DefRef>();
    const synthesizedFor = new Map<number, number>();
    for (const meta of this.classMetaByDef.values()) {
      for (const def of [meta.staticInitDefRef, meta.ctorDefRef]) if (def !== NO_DEF && isLocalDefRef(def)) synthesizedFor.set(defRefIndex(def), meta.declIndex);
      if (meta.staticInitDefRef !== NO_DEF) staticInitClass.set(defRefIndex(meta.staticInitDefRef), meta.classDefRef);
    }
    // Note: rewriting synthesizes @new factories on demand, appending to the end of SEC_DECLS; the loop reads declCount dynamically to cover them.
    const written = this.work.declCount; // later ones are factories, reached only through a class value checked where it was made
    for (let dIdx = 0; dIdx < this.work.declCount; dIdx++) {
      const decl = this.work.getDecl(dIdx);
      this.rootIndex = dIdx < written ? -1 : Number.POSITIVE_INFINITY;
      this.insideClass = synthesizedFor.get(dIdx) ?? decl.ownerDecl;
      if (decl.parameterInit !== NO_NODE && !this.rewrittenParamInits.has(dIdx)) {
        this.rewrittenParamInits.add(dIdx);
        this.staticThisClass = NO_DEF;
        const nextInit = asStmtId(this.rewriteNode(decl.parameterInit));
        if (nextInit !== decl.parameterInit) {
          this.work.setDeclParameterInit(makeLocalDefRef(dIdx), nextInit);
        }
      }
      if (decl.bodyNode !== NO_NODE) {
        this.staticThisClass = staticInitClass.get(dIdx) ?? NO_DEF;
        const nextBody = this.rewriteNode(decl.bodyNode);
        this.staticThisClass = NO_DEF;
        if (nextBody !== decl.bodyNode) {
          this.work.setDeclBody(makeLocalDefRef(dIdx), nextBody);
        }
      }
    }
  }

  /**
   * The binding type of a forwarded constructor parameter (synthesized constructor, `@new` factory): an optional one admits
   * the undefined `new` pads for it, as the parent's own `g?: T` / `g: T = …` binding does; the signature keeps the declared type.
   */
  private paramBindType(p: FuncParamInput<LocalTypeId>): LocalTypeId {
    const declared = this.ensureValidExprType(p.type);
    return p.optional === true && p.rest !== true ? this.typeTable.internUnion([declared, this.typeTable.internUndefined()]) : declared;
  }

  private voidTy(): LocalTypeId {
    if (this.cachedVoidTy === NO_TYPE) this.cachedVoidTy = this.typeTable.internVoid();
    return this.cachedVoidTy;
  }

  private unknownTy(): LocalTypeId {
    if (this.cachedUnknownTy === NO_TYPE) this.cachedUnknownTy = this.typeTable.internUnknown();
    return this.cachedUnknownTy;
  }

  private ensureValidExprType(candidate: LocalTypeId): LocalTypeId {
    return candidate !== NO_TYPE ? candidate : this.unknownTy();
  }

  // ---- 3.1 Index classes, members and SEC_BINDS class bindings of SEC_DECLS ----

  private indexDeclaredClassesAndBinds(): void {
    const work = this.work;
    for (let dIdx = 0; dIdx < work.declCount; dIdx++) {
      const d = work.getDecl(dIdx);
      if (d.kind !== DECL_CLASS) continue;
      const defRef = makeLocalDefRef(dIdx);
      const defKey = makeDefKey(work.moduleKey, d.declPath);
      const instanceTy = this.resolveOrInternClassInstanceType(defKey, d.typeId);
      const hasSuperFromProg = this.program?.classes.getClass(defKey)?.superDef !== undefined;

      const meta: LocalClassMeta = {
        classDefRef: defRef,
        declIndex: dIdx,
        declPath: d.declPath,
        name: d.name !== "" ? d.name : d.declPath,
        defKey,
        instanceTypeId: instanceTy,
        hasSuper: hasSuperFromProg,
        superDefRef: NO_DEF,
        ctorDefRef: NO_DEF,
        staticInitDefRef: NO_DEF,
        processedClassNode: false,
        staticFieldsByName: new Map<string, DefRef>(),
        instanceFieldsByName: new Map<string, DefRef>(), // detour-ok: field name to its row, per class
      };
      this.indexClassMeta(meta);
    }

    for (let i = 0; i < work.exportCount; i++) {
      const meta = this.classMetaByDef.get(work.getExport(i).targetDef);
      if (meta !== undefined && meta.ready === undefined && (work.getDecl(meta.declIndex).flags & DECL_FLAG_AMBIENT) === 0) {
        // Only whole-program reachability knows whether another module reads this hidden binding.
        meta.ready = work.addDecl(classReadyPath(meta.declPath), meta.name, DECL_GLOBAL, this.unknownTy(), DECL_FLAG_HIDDEN);
      }
    }

    // Direct members of a class: ownerDecl points at it (local declarations in methods have no ownerDecl).
    for (let dIdx = 0; dIdx < work.declCount; dIdx++) {
      const d = work.getDecl(dIdx);
      if (d.ownerDecl === NO_OWNER_DECL) continue;
      const ownerMeta = this.classMetaByDef.get(makeLocalDefRef(d.ownerDecl));
      if (ownerMeta === undefined) continue;

      const memberRef = makeLocalDefRef(dIdx);
      if (d.kind === DECL_CTOR) {
        ownerMeta.ctorDefRef = memberRef;
      } else if (d.kind === DECL_SUPER) {
        ownerMeta.hasSuper = true;
        if (ownerMeta.superDefRef === NO_DEF && d.typeId !== NO_TYPE) {
          ownerMeta.superDefRef = this.findDefRefForType(d.typeId);
        }
      } else if ((d.kind === DECL_FIELD || d.kind === DECL_GLOBAL) && (d.flags & DECL_FLAG_AMBIENT) === 0) {
        ((d.flags & DECL_FLAG_STATIC) !== 0 ? ownerMeta.staticFieldsByName : ownerMeta.instanceFieldsByName).set(d.name, memberRef);
      }
    }

    for (let bIdx = 1; bIdx <= work.bindCount; bIdx++) {
      const bId = asBindingId(bIdx);
      const b = work.getBind(bId);
      if (b.ownerOrDef <= 0) continue;
      const ref = asDefRef(b.ownerOrDef);
      const lowKind = b.kindAndFlags & 0xff;
      if (lowKind === BIND_CLASS) {
        this.classBindToDef.set(bId, ref);
        continue;
      }
      if (isLocalDefRef(ref)) {
        const dIdx = defRefIndex(ref);
        if (dIdx >= 0 && dIdx < work.declCount && work.getDecl(dIdx).kind === DECL_CLASS) {
          this.classBindToDef.set(bId, ref);
        }
      } else if (isImportDefRef(ref)) {
        const iIdx = defRefIndex(ref);
        if (iIdx >= 0 && iIdx < work.importCount) {
          const imp = work.getImport(iIdx);
          if (imp.kind === IMP_CLASS || this.program?.classes.hasClass(imp.defKey) === true) {
            this.classBindToDef.set(bId, ref);
          }
        }
      }
    }
  }

  private resolveOrInternClassInstanceType(defKey: DefKey, candidateTy: LocalTypeId): LocalTypeId {
    if (candidateTy !== NO_TYPE) {
      const entry = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, candidateTy));
      if (entry?.tag === TY_CLASS) return candidateTy;
    }
    return this.typeTable.internClass(defKey);
  }

  private findDefRefForType(typeId: LocalTypeId): DefRef {
    const entry = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, typeId));
    if (entry?.tag !== TY_CLASS) return NO_DEF;
    const targetDefKey = entry.def;
    const local = this.classMetaByKey.get(targetDefKey);
    if (local !== undefined) return local.classDefRef;
    for (let i = 0; i < this.work.importCount; i++) {
      if (this.work.getImport(i).defKey === targetDefKey) return makeImportDefRef(i);
    }
    return NO_DEF;
  }

  private staticClassDefOfExpr(exprId: NodeId): DefRef {
    if (exprId === NO_NODE) return NO_DEF;
    const k = this.work.kindOf(exprId);
    if (k === TK_IDENT) {
      const bindId = asBindingId(this.work.slotA(exprId));
      return this.classBindToDef.get(bindId) ?? NO_DEF;
    }
    if (k === HK_GLOBAL_GET) {
      const ref = asDefRef(this.work.slotA(exprId));
      if (isLocalDefRef(ref)) {
        const idx = defRefIndex(ref);
        if (idx >= 0 && idx < this.work.declCount && this.work.getDecl(idx).kind === DECL_CLASS) return ref;
      } else if (isImportDefRef(ref)) {
        const idx = defRefIndex(ref);
        if (idx >= 0 && idx < this.work.importCount) {
          const imp = this.work.getImport(idx);
          if (imp.kind === IMP_CLASS || this.program?.classes.hasClass(imp.defKey) === true) return ref;
        }
      }
    }
    return NO_DEF;
  }

  // ---- 3.2 First pass: scan all TK_CLASS_DECL / TK_CLASS_EXPR, merge instance fields into constructors and static fields and blocks into @static_init ----

  private discoverAndPrepareClassNodes(): void {
    const visited = new Uint8Array(this.work.nodeCount);
    const classNodes: { id: NodeId; inBlock: boolean }[] = [];

    const collect = (id: NodeId, inBlock = false): void => {
      const idx = id as number;
      if (idx <= 0 || idx >= visited.length || visited[idx] !== 0) return;
      visited[idx] = 1;
      const k = this.work.kindOf(id);
      if (k === NK_NONE) return;
      const nested = inBlock || k === HK_BLOCK || k === HK_BLOCK_EXPR || k === HK_CASE || k === HK_CATCH;
      forEachChild(this.work, id, child => collect(child, nested));
      if (k === TK_CLASS_DECL || k === TK_CLASS_EXPR) {
        classNodes.push({ id, inBlock });
      }
    };

    for (let i = 0; i < this.work.rootCount(); i++) {
      collect(this.work.rootAt(i));
    }
    const initialDecls = this.work.declCount;
    for (let j = 0; j < initialDecls; j++) {
      const d = this.work.getDecl(j);
      collect(d.parameterInit);
      collect(d.bodyNode);
    }

    for (const { id, inBlock } of classNodes) {
      this.prepareClassAstNode(id, inBlock);
    }
  }

  private metaOfNode(classNode: NodeId): LocalClassMeta {
    const meta = this.classMetaByDef.get(asDefRef(this.work.slotA(classNode)));
    if (meta === undefined) throw new Error(`t6-classes: class node #${classNode as number} has no declaration in ${this.work.moduleKey}`);
    return meta;
  }

  private indexClassMeta(meta: LocalClassMeta): void {
    this.classMetaByDef.set(meta.classDefRef, meta);
    this.classMetaByKey.set(meta.defKey, meta);
    if (this.program !== undefined) {
      const canon = this.program.decls.canonicalDefKey(meta.defKey);
      if (canon !== meta.defKey) this.classMetaByKey.set(canon, meta);
    }
  }

  private prepareClassAstNode(classNode: NodeId, inBlock = false): void {
    const work = this.work;
    const meta = this.metaOfNode(classNode);
    if (meta.processedClassNode) return;
    meta.processedClassNode = true;

    // If SEC_DECLS[classIdx].bodyNode still points back at TK_CLASS_*, clear it so nothing remains or is shared in the HIR output.
    if (work.getDecl(meta.declIndex).bodyNode === classNode) {
      work.setDeclBody(meta.classDefRef, NO_NODE);
    }

    const sliceLen = readHeadSliceLen(work, classNode);
    const superNode = sliceLen >= 1 ? readHeadSliceAt(work, classNode, 0) : NO_NODE;
    if (superNode !== NO_NODE) {
      meta.hasSuper = true;
      const supRef = this.staticClassDefOfExpr(superNode);
      if (supRef !== NO_DEF) {
        meta.superDefRef = supRef;
      } else if (work.typeOf(superNode) !== NO_TYPE) {
        const byTy = this.findDefRefForType(work.typeOf(superNode));
        if (byTy !== NO_DEF) meta.superDefRef = byTy;
      }
    }

    const instanceInitStmts: StmtId[] = [];
    const staticInitStmts: StmtId[] = [];

    for (let i = 1; i < sliceLen; i++) {
      const memberId = readHeadSliceAt(work, classNode, i);
      if (memberId === NO_NODE) continue;
      this.extractClassMember(meta, memberId, instanceInitStmts, staticInitStmts);
    }

    this.injectOrSynthesizeCtor(meta, classNode, instanceInitStmts);
    // A block-local class can read and write the enclosing block's locals.
    // Keep its synchronous initialization in that scope so capture analysis
    // sees the original owner. A direct @static_init has no environment.
    if (inBlock && staticInitStmts.length) {
      meta.inlineStatic = withNodeOrigin(work, classNode, () => this.ed.block(staticInitStmts));
    } else {
      this.synthesizeStaticInitIfNeeded(meta, classNode, staticInitStmts);
    }
  }

  // Preserve declaration evidence before the initializer moves into the constructor.
  private recordFieldLiteral(ref: DefRef | undefined, init: ExprId): void {
    if (ref !== undefined && init !== NO_NODE && [HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_STR, HK_LIT_NULL].some(k => k === this.work.kindOf(init))) {
      this.work.setDeclLiteralInit(ref, init);
    }
  }

  private extractClassMember(
    meta: LocalClassMeta,
    memberId: NodeId,
    instanceInitStmts: StmtId[],
    staticInitStmts: StmtId[],
  ): void {
    const work = this.work;
    const kind = work.kindOf(memberId);
    if (kind === NK_NONE) return;

    // 1. HK_OBJ_PROP: field declaration (flags & DECL_FLAG_STATIC separates static and instance fields)
    if (kind === HK_OBJ_PROP) {
      const propStr = asStrId(work.slotB(memberId));
      const fieldName = work.strings.get(propStr);
      const isStatic = (work.flagsOf(memberId) & DECL_FLAG_STATIC) !== 0;
      const initExpr = asExprId(work.slotA(memberId));
      if (!isStatic) this.recordFieldLiteral(meta.instanceFieldsByName.get(fieldName), initExpr);

      if (isStatic) {
        const hintTy = initExpr !== NO_NODE && work.typeOf(initExpr) !== NO_TYPE
          ? work.typeOf(initExpr)
          : work.typeOf(memberId);
        const staticDef = meta.staticFieldsByName.get(fieldName);
        if (staticDef === undefined) throw new Error(`t6-classes: static field ${fieldName} of ${meta.declPath} has no declaration`);
        if (initExpr !== NO_NODE) {
          const valTy = this.ensureValidExprType(hintTy);
          const setStmt = withNodeOrigin(work, memberId, () =>
            this.ed.exprStmt(this.ed.globalSet(valTy, staticDef, initExpr)),
          );
          staticInitStmts.push(setStmt);
        }
      } else if (initExpr !== NO_NODE) {
        const valTy = this.ensureValidExprType(
          work.typeOf(initExpr) !== NO_TYPE ? work.typeOf(initExpr) : work.typeOf(memberId),
        );
        const setStmt = withNodeOrigin(work, memberId, () => {
          const thisNode = this.ed.thisExpr(meta.instanceTypeId);
          return this.ed.exprStmt(this.ed.propSet(valTy, thisNode, propStr, initExpr));
        });
        instanceInitStmts.push(setStmt);
      }
      work.freeNode(memberId);
      return;
    }

    // 2. static { ... } initialization block (HK_BLOCK)
    if (kind === HK_BLOCK) {
      staticInitStmts.push(asStmtId(memberId));
      return;
    }

    // 3. Constructor and methods (TK_FN_EXPR, the declaration body is that node), accessor pairs (HK_OBJ_ACCESSOR(name, getter, setter)): strip the shell and hang the body in SEC_DECLS
    if (kind === HK_OBJ_ACCESSOR) {
      const b = work.slotB(memberId);
      const getter = asNodeId(work.extraAt(b));
      const setter = asNodeId(work.extraAt(b + 1));
      if (getter !== NO_NODE) this.wireClassMethodNode(meta, getter);
      if (setter !== NO_NODE) this.wireClassMethodNode(meta, setter);
      work.freeNode(memberId);
      return;
    }

    if (kind === TK_FN_EXPR) {
      this.wireClassMethodNode(meta, memberId);
      return;
    }

    // The class slice of lithEmitTir has only the member kinds above (checker/tir/classes.ts).
    throw new Error(`t6-classes: unexpected class member kind ${kind} (node #${memberId as number}) in ${meta.declPath}`);
  }

  private wireClassMethodNode(meta: LocalClassMeta, fnNode: NodeId): void {
    const work = this.work, defRef = asDefRef(work.slotA(work.at(fnNode, TK_FN_EXPR)));
    if (work.getDecl(defRefIndex(defRef)).kind === DECL_CTOR) meta.ctorDefRef = defRef;
    work.setDeclBody(defRef, readHeadSliceAt(work, fnNode, 0));
    writeDeclParams(work, defRef, takeShellParams(work, fnNode));
    work.freeNode(fnNode);
  }

  // ---- 3.3 Inject instance fields into constructors (base class entry / right after derived super(...) / synthesized default constructor) ----

  private injectOrSynthesizeCtor(
    meta: LocalClassMeta,
    originNode: NodeId,
    instanceInitStmts: readonly StmtId[],
  ): void {
    const work = this.work;

    if (meta.ctorDefRef !== NO_DEF) {
      const ctorIdx = defRefIndex(meta.ctorDefRef);
      let ctorBody = work.getDecl(ctorIdx).bodyNode;

      const parameterInit = work.getDecl(ctorIdx).parameterInit;
      if (parameterInit !== NO_NODE && meta.hasSuper) this.classBeforeSuper(parameterInit);
      if (parameterInit !== NO_NODE && !meta.hasSuper) {
        // Base instance fields initialize before parameter defaults; derived fields follow super().
        const merged: NodeId[] = [...instanceInitStmts];
        for (let i = 0; i < readSliceLen(work, parameterInit); i++) merged.push(readSliceAt(work, parameterInit, i));
        work.replaceSliceNodes(parameterInit, merged);
        return;
      }

      if (ctorBody === NO_NODE) {
        const synthBlk = withNodeOrigin(work, originNode, () => this.ed.block(meta.hasSuper ? [] : instanceInitStmts));
        work.setDeclBody(meta.ctorDefRef, synthBlk);
        if (!meta.hasSuper) return;
        ctorBody = synthBlk;
      }

      if (work.kindOf(ctorBody) !== HK_BLOCK) {
        ctorBody = withNodeOrigin(work, ctorBody, () => this.ed.block([asStmtId(ctorBody)]));
        work.setDeclBody(meta.ctorDefRef, ctorBody);
      }

      if (!meta.hasSuper) {
        // Base class: inject at constructor entry in declaration order.
        const existingLen = readSliceLen(work, ctorBody);
        const merged: NodeId[] = [...instanceInitStmts];
        for (let i = 0; i < existingLen; i++) merged.push(readSliceAt(work, ctorBody, i));
        work.replaceSliceNodes(ctorBody, merged);
        return;
      }

      this.lowerDerivedBody(ctorBody, instanceInitStmts, parameterInit);
      return;
    }

    // A derived class without explicit constructor and instance field initializers gets no forwarding constructor: the target of new and super(...) is the first
    // constructor up the chain (t5 packs arguments by its implementation signature; ctorOf in m4 calls it).
    if (meta.hasSuper && instanceInitStmts.length === 0) return;

    // No explicit constructor: synthesize a default one and register it in SEC_DECLS.
    withNodeOrigin(work, originNode, () => {
      if (!meta.hasSuper) {
        const ctorTy = this.typeTable.internFunc([{ params: [], returnType: meta.instanceTypeId }]);
        const bodyBlk = this.ed.block(instanceInitStmts);
        meta.ctorDefRef = work.addDecl(
          `${meta.declPath}.constructor`,
          "constructor",
          DECL_CTOR,
          ctorTy,
          0,
          bodyBlk,
          meta.declIndex,
        );
        writeDeclParams(work, meta.ctorDefRef, []);
        return;
      }

      // Synthesized default constructor of a derived class: parameters as the first constructor up the chain (the signature t5 uses to pack `new` arguments), call
      // HK_SUPER_CTOR(this, superclass, args...), then run instance field initialization.
      const baseSig = this.ctorPlanFromChain(meta.classDefRef, meta.instanceTypeId, false)
        ?? (meta.superDefRef !== NO_DEF ? this.resolveCtorSignature(meta.superDefRef, NO_TYPE) : undefined);
      const params: readonly FuncParamInput<LocalTypeId>[] = baseSig !== undefined ? baseSig.params : [];
      const ctorTy = this.typeTable.internFunc([
        {
          ...(baseSig !== undefined && baseSig.typeParams.length > 0 ? { typeParams: baseSig.typeParams } : {}),
          params,
          returnType: meta.instanceTypeId,
        },
      ]);
      // The forwarding function has no source declaration, so it is anonymous; forwarded parameters do not count in the class value's length.
      const ctorDef = work.addDecl(
        `${meta.declPath}.constructor`,
        "",
        DECL_CTOR,
        ctorTy,
        DECL_FLAG_ANONYMOUS,
        NO_NODE,
        meta.declIndex,
      );
      meta.ctorDefRef = ctorDef;

      const forwardedArgs: ExprId[] = [];
      const paramBinds: BindingId[] = [];
      for (let i = 0; i < params.length; i++) {
        const p = params[i]!;
        const pTy = this.paramBindType(p);
        const pName = p.name !== undefined && p.name !== "" ? p.name : `$arg${i}`;
        const pBind = work.addBind(pName, pTy, BIND_PARAM, ctorDef as number);
        paramBinds.push(pBind);
        forwardedArgs.push(this.ed.localGet(pTy, pBind));
      }
      writeDeclParams(work, ctorDef, paramBinds);

      // The target is the superclass DefRef (as the checker writes for super(...) and HK_NEW_DIRECT).
      const superCall = this.ed.superCtor(
        this.voidTy(),
        this.ed.thisExpr(meta.instanceTypeId),
        meta.superDefRef,
        forwardedArgs,
      );
      const stmts: StmtId[] = [this.ed.exprStmt(superCall), ...instanceInitStmts];
      work.setDeclBody(ctorDef, this.ed.block(stmts));
    });
  }

  private isNestedThisBoundary(kind: NodeKind | typeof NK_NONE): boolean {
    return kind === TK_CLASS_DECL || kind === TK_CLASS_EXPR || kind === TK_FUNC_DECL || kind === TK_FN_EXPR || kind === TK_ARROW_FN;
  }

  private isSuperStatement(stmt: NodeId): boolean {
    return this.work.kindOf(stmt) === HK_EXPR_STMT && this.work.kindOf(asNodeId(this.work.slotA(stmt))) === HK_SUPER_CTOR;
  }

  /**
   * `new.target` where super(...) may not have returned: there is no `this` yet, and nothing may use the object that is going to be it.
   * Another object of its class answers; an arrow function captures that one. `root` is the block of the constructor or of its parameters.
   */
  private classBeforeSuper(root: NodeId): void {
    const w = this.work, ed = this.ed;
    let held: SynthBind | undefined;
    const another = (type: LocalTypeId): ExprId => ed.intrinsic(type, INTR_SAME_CLASS, [ed.thisExpr(type)]);
    const visitor = (inArrow: boolean) => (n: NodeId): NodeId => {
      if (!n) return n;
      const kind = w.kindOf(n);
      if (kind === HK_THIS && (w.flagsOf(n) & FLAG_THIS_CLASS) !== 0) return withNodeOrigin(w, n, () => {
        const type = this.ensureValidExprType(w.typeOf(n));
        w.freeNode(n);
        if (!inArrow) return another(type);
        held ??= w.allocTemp("newTarget", this.synthSeq++, type, BIND_TEMP);
        return this.tb.ident(type, held.bind, held.nameStr);
      });
      if (kind === TK_ARROW_FN) mapChildrenInPlace(w, n, inside);
      else if (!this.isNestedThisBoundary(kind)) mapChildrenInPlace(w, n, inArrow ? inside : outside);
      return n;
    };
    const inside = visitor(true), outside = visitor(false);
    const stmts: NodeId[] = [];
    for (let i = 0; i < readSliceLen(w, root); i++) stmts.push(readSliceAt(w, root, i));
    for (const stmt of stmts) {
      outside(stmt);
      if (this.isSuperStatement(stmt)) break;
    }
    if (held !== undefined) {
      const { bind, typeId } = held as SynthBind;
      w.replaceSliceNodes(root, [withNodeOrigin(w, root, () => ed.letStmt(bind, another(typeId), VAR_CONST)), ...stmts]);
    }
  }

  private lowerDerivedBody(body: NodeId, fields: readonly StmtId[], parameterInit: NodeId): void {
    const w = this.work, ed = this.ed;
    this.classBeforeSuper(body);
    const acc: SuperScan = { returns: false, tried: false, arrows: [], early: [] };
    this.superRuns(parameterInit, acc); // only for the arrow functions: TypeScript refuses super() in there (TS2336)
    const runs = this.superRuns(body, acc);
    const out: NodeId[] = [];
    let direct = false;
    for (let i = 0; i < readSliceLen(w, body); i++) {
      const stmt = readSliceAt(w, body, i);
      out.push(stmt);
      if (this.isSuperStatement(stmt)) {
        direct = true;
        out.push(...fields);
      }
    }
    direct &&= runs === 1;
    if (direct && !acc.returns && acc.early.length === 0) {
      if (fields.length) w.replaceSliceNodes(body, out);
      return;
    }

    const bool = this.typeTable.internBoolean();
    const bound = w.allocTemp("thisBound", this.synthSeq++, bool, BIND_TEMP);
    const flag = () => this.tb.ident(bool, bound.bind, bound.nameStr);
    const fail = () => ed.ifStmt(ed.unary(bool, UOP_NOT, flag()), this.referenceError(ed.litStr(this.typeTable.internString(),
      "Must call super constructor in derived class before accessing 'this' or returning from derived constructor")));
    // What an arrow function captures that may be made before super(...) has returned: a variable that every super(...) fills.
    // `thisIn` finds a `this` in each of them, because superRuns lists no other ones; that of `new.target` is one too, of the same type.
    const early = new Set(direct ? acc.early : acc.arrows);
    const later = early.size > 0 ? w.allocTemp("this", this.synthSeq++, this.ensureValidExprType(w.typeOf(this.thisIn([...early][0]!))), BIND_TEMP) : undefined;
    const readLater = (n: NodeId): NodeId => {
      if (w.kindOf(n) !== HK_THIS) {
        if (n && (w.kindOf(n) === TK_ARROW_FN || !this.isNestedThisBoundary(w.kindOf(n)))) mapChildrenInPlace(w, n, readLater);
        return n;
      }
      return withNodeOrigin(w, n, () => {
        w.freeNode(n);
        return ed.blockExpr(later!.typeId, [fail()], this.tb.ident(later!.typeId, later!.bind, later!.nameStr));
      });
    };
    let placed = false;
    let exit = 0;
    const visit = (n: NodeId): NodeId => {
      if (early.has(n)) return readLater(n);
      if (!n || this.isNestedThisBoundary(w.kindOf(n))) return n;
      // Bare returns reach the shared check *after* intervening finally blocks.
      // Object returns bypass it. The label cannot be a source identifier.
      if (w.kindOf(n) === HK_RETURN && (!w.slotA(n) || w.kindOf(asNodeId(w.slotA(n))) === HK_LIT_UNDEF)) {
        exit ||= w.internStr("#ctor.exit");
        if (exit > 0xffff) throw new RangeError("constructor exit label exceeds HIR label width");
        w.rewriteNode(n, HK_BREAK, 0, NO_TYPE, exit, 0);
        return n;
      }
      mapChildrenInPlace(w, n, visit);
      if (w.kindOf(n) !== HK_SUPER_CTOR) return n;
      return withNodeOrigin(w, n, () => {
        const ty = this.ensureValidExprType(w.typeOf(n));
        const tmp = w.addBind(`$super${this.synthSeq++}`, ty, BIND_TEMP);
        const stmts: StmtId[] = [];
        let call = asExprId(n);
        if (runs > 1 || acc.tried) {
          const plan = this.guardedSuperCall(n, runs > 1 ? bound : undefined);
          stmts.push(...plan.stmts);
          call = plan.call;
        }
        stmts.push(ed.letStmt(tmp, call, VAR_CONST), ed.exprStmt(this.tb.assign(bool, AOP_ASSIGN, flag(), ed.litBool(bool, true))));
        if (later !== undefined) stmts.push(ed.exprStmt(this.tb.assign(later.typeId, AOP_ASSIGN, this.tb.ident(later.typeId, later.bind, later.nameStr), ed.thisExpr(later.typeId))));
        for (const f of fields) stmts.push(placed ? asStmtId(cloneHirSubtree(w, f)) : f);
        placed = true;
        return ed.blockExpr(ty, stmts, ed.localGet(ty, tmp));
      });
    };
    visit(parameterInit);
    visit(body);
    withNodeOrigin(w, body, () => {
      const head = ed.letStmt(bound.bind, ed.litBool(bool, false), VAR_LET);
      const vars = later === undefined ? [head] : [head, ed.letStmt(later.bind, undefined, VAR_LET)];
      const stmts: StmtId[] = [];
      for (let i = 0; i < readSliceLen(w, body); i++) stmts.push(asStmtId(readSliceAt(w, body, i)));
      if (exit) {
        const block = ed.block(stmts, asStrId(exit));
        stmts.splice(0, stmts.length, block);
      }
      // An arrow function in the default of a parameter captures them as well.
      if (parameterInit === NO_NODE) stmts.unshift(...vars);
      else w.replaceSliceNodes(parameterInit, [...vars, ...Array.from({ length: readSliceLen(w, parameterInit) }, (_, i) => readSliceAt(w, parameterInit, i))]);
      w.replaceSliceNodes(body, [...stmts, fail()]);
    });
  }

  private referenceError(message: ExprId): StmtId {
    return this.langItem?.(this.work, this.typeTable, LANG_THROW_REFERENCE_ERROR) !== undefined
      ? this.ed.exprStmt(this.langCall(LANG_THROW_REFERENCE_ERROR, this.typeTable.internNever(), [message]))
      : this.ed.throwStmt(message);
  }

  /** How many super(...) can run one after the other: one of the branches of a condition, and in a loop more than there are. */
  private superRuns(n: NodeId, acc: SuperScan): number {
    if (n === NO_NODE) return 0;
    const kind = this.work.kindOf(n);
    if (kind === TK_ARROW_FN && this.thisIn(n) !== NO_NODE) acc.arrows.push(n);
    if (kind === NK_NONE || this.isNestedThisBoundary(kind)) return 0;
    if (kind === HK_RETURN) acc.returns = true;
    if (kind === HK_SUPER_CTOR) {
      forEachChild(this.work, n, (c) => { this.superRuns(c, acc); });
      acc.early = [...acc.arrows];
      return 1;
    }
    const parts: number[] = [];
    forEachChild(this.work, n, (c) => { parts.push(this.superRuns(c, acc)); });
    const [test = 0, ...branches] = parts;
    const runs = kind === HK_IF || kind === HK_COND ? test + Math.max(0, ...branches) : parts.reduce((sum, part) => sum + part, 0);
    if (kind === HK_TRY && runs > 0) acc.tried = true;
    return REPEATING_KINDS.has(kind) ? 2 * runs : runs;
  }

  /** Where an arrow function first reads the `this` around it. */
  private thisIn(n: NodeId): NodeId {
    let found: NodeId = NO_NODE;
    forEachChild(this.work, n, (c) => {
      if (found !== NO_NODE) return;
      const kind = this.work.kindOf(c);
      if (kind === HK_THIS) found = c;
      else if (kind === TK_ARROW_FN || !this.isNestedThisBoundary(kind)) found = this.thisIn(c);
    });
    return found;
  }

  /**
   * One super(...) of a constructor in which another can come before or after it, or which goes on after it threw (ECMA-262 SuperCall):
   * the arguments are evaluated once into temps; when `this` is already bound (`bound`, where that can be) the parent constructor still runs completely (Construct, FLAG_SUPER_FRESH) and
   * then BindThisValue throws ReferenceError, before the field initializers; otherwise the call initializes `this` and sets the
   * flag. Each Construct makes its own object, because an earlier one that threw may have left its object to others. The one that
   * `new` made only gives the class. `stmts` precede the real call. Consumes `call`'s node.
   */
  private guardedSuperCall(call: NodeId, bound: SynthBind | undefined): { stmts: StmtId[]; call: ExprId } {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;
    return withNodeOrigin(work, call, () => {
      const boolTy = this.typeTable.internBoolean();
      const resTy = this.ensureValidExprType(work.typeOf(call));
      const recv = asNodeId(work.slotA(call));
      const parent = asDefRef(readCallRecvMember(work, call));
      const targs: LocalTypeId[] = [];
      for (let j = 0; j < readCallTypeArgCount(work, call); j++) targs.push(readCallTypeArgAt(work, call, j));
      const stmts: StmtId[] = [];
      const temps: SynthBind[] = [];
      for (let i = 0; i < readCallArgCount(work, call); i++) {
        const arg = readCallArgAt(work, call, i);
        const t = work.allocTemp("superArg", this.synthSeq++, this.ensureValidExprType(work.typeOf(arg)), BIND_TEMP);
        stmts.push(ed.letStmt(t.bind, arg, VAR_CONST));
        temps.push(t);
      }
      const args = (): ExprId[] => temps.map((t) => tb.ident(t.typeId, t.bind, t.nameStr));
      work.freeNode(call);
      const self = this.ensureValidExprType(work.typeOf(recv));
      const another = (): ExprId => ed.intrinsic(self, INTR_SAME_CLASS, [asExprId(cloneHirSubtree(work, recv))]);
      if (bound !== undefined) {
        const fresh = ed.superCtor(resTy, another(), parent, args(), targs);
        work.setFlags(fresh, FLAG_SUPER_FRESH);
        const message = ed.litStr(this.typeTable.internString(), "Super constructor may only be called once");
        stmts.push(ed.ifStmt(tb.ident(boolTy, bound.bind, bound.nameStr), ed.block([ed.exprStmt(fresh), this.referenceError(message)])));
      }
      return { stmts, call: ed.superCtor(resTy, another(), parent, args(), targs) };
    });
  }

  private langCall(name: string, resTy: LocalTypeId, args: readonly ExprId[]): ExprId {
    this.langCallFn ??= makeLangCall(this.work, this.typeTable, this.ed, this.langItem);
    return this.langCallFn(name, resTy, args);
  }

  // ---- 3.4 Merge static fields and static {} blocks into @static_init ----

  private synthesizeStaticInitIfNeeded(
    meta: LocalClassMeta,
    originNode: NodeId,
    staticInitStmts: readonly StmtId[],
  ): void {
    if (staticInitStmts.length === 0) return;
    withNodeOrigin(this.work, originNode, () => {
      const fnTy = this.typeTable.internFunc([{ params: [], returnType: this.voidTy() }]);
      const bodyBlk = this.ed.block(staticInitStmts);
      meta.staticInitDefRef = this.work.addDecl(
        `${meta.declPath}.@static_init`,
        "",
        DECL_FUNC,
        fnTy,
        DECL_FLAG_STATIC | DECL_FLAG_ANONYMOUS,
        bodyBlk,
      );
      writeDeclParams(this.work, meta.staticInitDefRef, []);
    });
  }

  // ---- 3.5 Classes as values: synthesize one @new factory on demand (args...) => HK_NEW_DIRECT(ClassDef, args) ----

  private resolveCtorSignature(classDefRef: DefRef, siteTypeHint: LocalTypeId): CtorSignaturePlan {
    const work = this.work;
    let instanceTypeId = NO_TYPE;
    let ctorDefRef: DefRef = NO_DEF;

    if (isLocalDefRef(classDefRef)) {
      const meta = this.classMetaByDef.get(classDefRef);
      if (meta !== undefined) {
        instanceTypeId = meta.instanceTypeId;
        ctorDefRef = meta.ctorDefRef;
      } else {
        const d = work.getDecl(defRefIndex(classDefRef));
        instanceTypeId = this.resolveOrInternClassInstanceType(makeDefKey(work.moduleKey, d.declPath), d.typeId);
      }
    } else if (isImportDefRef(classDefRef)) {
      const imp = work.getImport(defRefIndex(classDefRef));
      instanceTypeId = this.resolveOrInternClassInstanceType(imp.defKey, imp.localTypeId);
    }
    if (instanceTypeId === NO_TYPE) instanceTypeId = this.unknownTy();
    // Only local class metadata sets ctorDefRef. Imported factories must start
    // at the canonical class itself before looking for an inherited constructor.
    if (ctorDefRef === NO_DEF) {
      const inherited = this.ctorPlanFromChain(classDefRef, instanceTypeId, isImportDefRef(classDefRef));
      if (inherited !== undefined) return inherited;
    }

    // 1. Prefer the signature from the TY_FUNC type of the explicit / synthesized DECL_CTOR.
    if (ctorDefRef !== NO_DEF && isLocalDefRef(ctorDefRef)) {
      const ctorDecl = work.getDecl(defRefIndex(ctorDefRef));
      if (ctorDecl.typeId !== NO_TYPE) {
        const e = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, ctorDecl.typeId));
        if (e?.tag === TY_FUNC && e.signatures.length > 0) {
          return this.ctorPlan(e.signatures[0]!, instanceTypeId);
        }
      }
    }

    // 2. If the reference site or the import declaration carries a constructor TY_FUNC signature, reuse its parameters.
    const hintSources: LocalTypeId[] = [siteTypeHint];
    if (isImportDefRef(classDefRef)) {
      hintSources.push(work.getImport(defRefIndex(classDefRef)).localTypeId);
    } else if (isLocalDefRef(classDefRef)) {
      hintSources.push(work.getDecl(defRefIndex(classDefRef)).typeId);
    }

    for (let i = 0; i < hintSources.length; i++) {
      const hTy = hintSources[i]!;
      if (hTy === NO_TYPE) continue;
      const e = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, hTy));
      // The class value type `typeof C` / `new (...) => C` is an object with construct signatures; the older factory function type TY_FUNC still works.
      const hintSigs = e?.tag === TY_FUNC ? e.signatures : e?.tag === TY_OBJECT ? e.constructSignatures : [];
      if (hintSigs.length > 0) {
        const sig = hintSigs[0]!;
        const retEntry = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, sig.returnType));
        const resolvedInst = retEntry?.tag === TY_CLASS ? sig.returnType : instanceTypeId;
        return this.ctorPlan(sig, resolvedInst);
      }
    }

    return { typeParams: [], params: [], instanceTypeId };
  }

  /**
   * Type (of this segment) of the first constructor up the inheritance chain (including itself for imported class factories): classes of this module use their (explicit or synthesized) constructor, others the class table of ProgramIndex;
   * NO_TYPE if none. For a derived class without its own constructor, the `@new` factory parameters when no forwarding constructor is synthesized, and the parameters of the synthesized one (with instance field initializers), match
   * the signature t5 uses to pack `new` arguments (resolveConstructorSigTypeId).
   */
  private ctorTypeFromChain(classDefRef: DefRef, includeSelf: boolean): LocalTypeId {
    const program = this.program;
    const importer = this.foreignTypes;
    if (program === undefined || importer === undefined) return NO_TYPE;
    const own = program.decls.canonicalDefKey(this.work.resolveDefKey(classDefRef));
    let def: DefKey | undefined = includeSelf ? own : program.classes.getClass(own)?.superDef;
    for (let depth = 0; def !== undefined && depth < 64; depth++) {
      const canon = program.decls.canonicalDefKey(def);
      const local = this.classMetaByKey.get(canon);
      if (local !== undefined && local.ctorDefRef !== NO_DEF) return this.work.getDecl(defRefIndex(local.ctorDefRef)).typeId;
      const cls = program.classes.getClass(canon);
      if (cls === undefined) return NO_TYPE;
      if (cls.ctorDeclId !== undefined) {
        const d = program.decls.getDecl(cls.ctorDeclId);
        if (d === undefined) return NO_TYPE;
        return d.moduleKey === this.work.moduleKey ? d.localTypeId : importer.importType(d.moduleKey, d.localTypeId);
      }
      def = cls.superDef;
    }
    return NO_TYPE;
  }

  /** Signature (parameter list) of ctorTypeFromChain; undefined when the chain has no constructor */
  private ctorPlanFromChain(classDefRef: DefRef, instanceTypeId: LocalTypeId, includeSelf: boolean): CtorSignaturePlan | undefined {
    const inherited = this.ctorTypeFromChain(classDefRef, includeSelf);
    const e = inherited !== NO_TYPE ? this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, inherited)) : undefined;
    if (e?.tag !== TY_FUNC || e.signatures.length === 0) return undefined;
    return this.ctorPlan(e.signatures[0]!, instanceTypeId);
  }

  private ctorPlan(sig: FuncSig<LocalTypeId>, instanceTypeId: LocalTypeId): CtorSignaturePlan {
    return {
      typeParams: sig.typeParams,
      params: sig.params.map((p) => ({ name: p.name, type: this.ensureValidExprType(p.type), optional: p.optional, rest: p.rest })),
      instanceTypeId,
    };
  }

  private getOrCreateNewFactory(classDefRef: DefRef, siteNode: NodeId): {
    readonly factoryDefRef: DefRef;
    readonly factoryFuncTy: LocalTypeId;
  } {
    const classKey = this.work.resolveDefKey(classDefRef);
    const existing = this.newFactoryByClass.get(classKey);
    if (existing !== undefined) {
      const i = defRefIndex(existing);
      const type = isImportDefRef(existing) ? this.work.getImport(i).localTypeId : this.work.getDecl(i).typeId;
      return { factoryDefRef: existing, factoryFuncTy: type };
    }

    // t5 has retargeted lib imports to their implementation classes. A class
    // with a public "new" binding must use that factory even as a value:
    // its implementation constructor may take private state instead.
    if (this.stdIndex && this.foreignTypes && isImportDefRef(classDefRef)) {
      for (const [path, cls] of this.stdIndex.lib) {
        if (cls.kind !== "class" || cls.def !== classKey) continue;
        const factory = this.stdIndex.lib.get(stdLibKey(path, "new"));
        if (factory?.kind !== "function") continue;
        const { moduleKey, declPath } = splitDefKey(factory.def);
        const decl = this.program!.decls.resolveAndGet(factory.def)!;
        const type = this.foreignTypes.importType(decl.moduleKey, decl.localTypeId);
        const ref = this.work.addImport(moduleKey, declPath, IMP_FUNC, type);
        this.newFactoryByClass.set(classKey, ref);
        return { factoryDefRef: ref, factoryFuncTy: type };
      }
    }

    const siteHintTy = siteNode !== NO_NODE ? this.work.typeOf(siteNode) : NO_TYPE;
    const plan = this.resolveCtorSignature(classDefRef, siteHintTy);

    let factoryPath: string;
    if (isLocalDefRef(classDefRef)) {
      const meta = this.classMetaByDef.get(classDefRef);
      const basePath = meta !== undefined ? meta.declPath : this.work.getDecl(defRefIndex(classDefRef)).declPath;
      factoryPath = `${basePath}.@new`;
    } else {
      const imp = this.work.getImport(defRefIndex(classDefRef));
      factoryPath = `$import.${imp.moduleKey}.${imp.declPath}.@new`;
    }

    const factoryFuncTy = this.typeTable.internFunc([
      {
        ...(plan.typeParams.length > 0 ? { typeParams: plan.typeParams } : {}),
        params: plan.params,
        returnType: plan.instanceTypeId,
      },
    ]);

    const factoryDefRef = this.work.addDecl(factoryPath, "", DECL_FUNC, factoryFuncTy, DECL_FLAG_ANONYMOUS, NO_NODE);
    this.newFactoryByClass.set(classKey, factoryDefRef);

    withNodeOrigin(this.work, siteNode, () => {
      const argExprs: ExprId[] = [];
      const paramBinds: BindingId[] = [];
      for (let i = 0; i < plan.params.length; i++) {
        const p = plan.params[i]!;
        const pTy = this.paramBindType(p);
        const pName = p.name !== undefined && p.name !== "" ? p.name : `$arg${i}`;
        const pBind = this.work.addBind(pName, pTy, BIND_PARAM, factoryDefRef as number);
        paramBinds.push(pBind);
        argExprs.push(this.ed.localGet(pTy, pBind));
      }
      writeDeclParams(this.work, factoryDefRef, paramBinds);
      const newTargs: LocalTypeId[] = [];
      for (let j = 0; j < plan.typeParams.length; j++) {
        const tpId = plan.typeParams[j]!.paramId;
        if (tpId !== NO_TYPE) newTargs.push(tpId);
      }
      const newCall = this.ed.newDirect(plan.instanceTypeId, classDefRef, argExprs, newTargs);
      const bodyBlk = this.ed.block([this.ed.returnStmt(newCall)]);
      this.work.setDeclBody(factoryDefRef, bodyBlk);
    });

    return { factoryDefRef, factoryFuncTy };
  }

  private staticInitializer(meta: LocalClassMeta): StmtId | undefined {
    if (meta.inlineStatic !== undefined) {
      const saved = this.staticThisClass;
      this.staticThisClass = meta.classDefRef;
      try {
        return asStmtId(this.rewriteNode(meta.inlineStatic));
      } finally {
        this.staticThisClass = saved;
      }
    }
    if (meta.staticInitDefRef !== NO_DEF) {
      return this.ed.exprStmt(this.ed.callDirect(this.voidTy(), meta.staticInitDefRef, []));
    }
    return undefined;
  }

  private classReadyGuard(classDefRef: DefRef): StmtId | undefined {
    if (isLocalDefRef(classDefRef)) {
      const meta = this.classMetaByDef.get(classDefRef);
      if (meta === undefined || (this.work.getDecl(meta.declIndex).flags & DECL_FLAG_AMBIENT) !== 0) return undefined;
      if (meta.ready === undefined) throw new Error(`t6-classes: missing declaration for ${meta.defKey}`);
      return this.readyCheck(meta.ready, meta.name);
    }
    const decl = this.program?.decls.resolveAndGet(this.work.resolveDefKey(classDefRef));
    if (decl !== undefined) {
      if ((decl.flags & DECL_FLAG_AMBIENT) !== 0) return undefined;
      const ready = this.work.addImport(decl.moduleKey, classReadyPath(decl.declPath), IMP_VALUE, this.unknownTy());
      return this.readyCheck(ready, decl.name);
    }
    if (isImportDefRef(classDefRef)) {
      const imp = this.work.getImport(defRefIndex(classDefRef));
      const ready = this.work.addImport(imp.moduleKey, classReadyPath(imp.declPath), IMP_VALUE, this.unknownTy());
      return this.readyCheck(ready, imp.declPath);
    }
    return undefined;
  }

  private emitClassValueClosure(classDefRef: DefRef, siteNode: NodeId, init?: LocalClassMeta): ExprId {
    const { factoryDefRef, factoryFuncTy } = this.getOrCreateNewFactory(classDefRef, siteNode);
    const siteTy = this.work.typeOf(siteNode);
    const siteEntry = siteTy !== NO_TYPE ? this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, siteTy)) : undefined;
    // The type of a class value is `typeof C` (object with construct signatures and OBJ_FLAG_CLASS_CTOR); when the reference site only wrote the instance type class(C) (class name references synthesized by the front end,
    // such as instanceof of `#x in o`), supply the same `typeof C` from the factory signature.
    const closureTy = siteTy !== NO_TYPE && siteEntry?.tag !== TY_CLASS ? siteTy : this.classCtorTypeOf(factoryFuncTy);

    return withNodeOrigin(this.work, siteNode, () => {
      const closureExpr = this.ed.closure(closureTy, factoryDefRef, []);
      if (this.work.kindOf(siteNode) === HK_GLOBAL_GET && (this.work.flagsOf(siteNode) & FLAG_TDZ_CHECK) !== 0) {
        const guard = this.classReadyGuard(classDefRef);
        if (guard !== undefined) return this.ed.blockExpr(closureTy, [guard], closureExpr);
      }
      const stmt = init && this.staticInitializer(init);
      return stmt === undefined ? closureExpr : this.ed.blockExpr(closureTy, [stmt], closureExpr);
    });
  }

  /** `typeof C` from the @new factory's function type: its signature as the one construct signature. */
  private classCtorTypeOf(factoryFuncTy: LocalTypeId): LocalTypeId {
    const e = this.typeTable.getType(factoryFuncTy);
    if (e?.tag !== TY_FUNC) return factoryFuncTy;
    return this.typeTable.internObject({ members: [], constructSignatures: e.signatures, flags: OBJ_FLAG_CLASS_CTOR });
  }

  // ---- 3.6 Second pass: remove TK_CLASS_DECL, TK_CLASS_EXPR, class name references in value position and all TK_NEW ----

  private lowerNode(id: NodeId): NodeId {
    if (id === NO_NODE) return NO_NODE;
    const work = this.work;
    const kind = work.kindOf(id);
    if (kind === NK_NONE) return id;

    switch (kind) {
      case TK_CLASS_DECL: {
        const meta = this.metaOfNode(id);
        if (!meta.processedClassNode) this.prepareClassAstNode(id);
        const replacement = withNodeOrigin(work, id, () => {
          const steps: StmtId[] = [];
          const base = this.earlyClass(meta.superDefRef);
          if (base !== undefined) steps.push(this.ed.exprStmt(this.ed.globalGet(this.unknownTy(), base.ready, base.flags)));
          const init = this.staticInitializer(meta);
          if (init !== undefined) steps.push(init);
          if (meta.ready !== undefined) {
            const bool = this.typeTable.internBoolean();
            steps.push(this.ed.exprStmt(this.ed.globalSet(bool, meta.ready, this.ed.litBool(bool, true))));
          }
          return steps.length === 1 ? steps[0]! : this.ed.block(steps);
        });
        work.freeNode(id);
        return replacement;
      }

      case TK_CLASS_EXPR: {
        const meta = this.metaOfNode(id);
        if (!meta.processedClassNode) this.prepareClassAstNode(id);
        const replacement = this.emitClassValueClosure(meta.classDefRef, id, meta);
        work.freeNode(id);
        return replacement;
      }

      case TK_NEW: {
        const rawCallee = asExprId(work.slotA(id));
        const argc = readCallArgCount(work, id);
        const args: ExprId[] = [];
        for (let i = 0; i < argc; i++) {
          args.push(asExprId(this.rewriteNode(readCallArgAt(work, id, i))));
        }
        const targc = readCallTypeArgCount(work, id);
        const targs: LocalTypeId[] = [];
        for (let j = 0; j < targc; j++) {
          targs.push(readCallTypeArgAt(work, id, j));
        }

        // Dynamic class value expression `new C(args)` -> HK_CALL_CLOSURE(calleeExpr, args, targs) calling its @new factory closure.
        const loweredCallee = asExprId(this.rewriteNode(rawCallee));
        const resTy = this.ensureValidExprType(work.typeOf(id));
        const closureCall = withNodeOrigin(work, id, () =>
          this.ed.callClosure(resTy, loweredCallee, args, targs),
        );
        // t5 gives flat arguments to new of a dynamic class value; a dynamic spread as last argument has FLAG_CALL_SPREAD, copied to the indirect call.
        if ((work.flagsOf(id) & FLAG_CALL_SPREAD) !== 0) work.setFlags(closureCall, FLAG_CALL_SPREAD);
        work.freeNode(id);
        return closureCall;
      }

      case HK_THIS: {
        if (this.staticThisClass === NO_DEF) return id;
        const classValue = this.emitClassValueClosure(this.staticThisClass, id);
        work.freeNode(id);
        return classValue;
      }

      case TK_ARROW_FN: {
        this.rewriteFnParameterInit(id);
        mapChildrenInPlace(work, id, (c) => this.rewriteNode(c));
        return id;
      }

      case TK_FN_EXPR:
      case TK_FUNC_DECL: { // binds its own `this`
        const saved = this.staticThisClass;
        this.staticThisClass = NO_DEF;
        try {
          this.rewriteFnParameterInit(id);
          mapChildrenInPlace(work, id, (c) => this.rewriteNode(c));
        } finally {
          this.staticThisClass = saved;
        }
        return id;
      }

      // `x instanceof C` with C statically naming a class -> HK_INSTANCEOF(x, DefRef of C): the class is not used as a value and no @new factory is synthesized;
      // when the right side is a runtime class value (`k: typeof A`) keep HK_BINARY(instanceof) and rewrite the right operand into a class value as usual.
      // `x instanceof T.Instant` through a const alias T of a std namespace: t5 keeps the alias read (it may be in its TDZ)
      // as HK_SEQ(read, class); the class is still static, so the test is HK_INSTANCEOF too, the read evaluated after x
      // (a temp holds x unless its first read can be delayed)
      case HK_BINARY: {
        if (work.flagsOf(id) === BOP_INSTANCEOF) {
          const right = asNodeId(work.slotB(id));
          const aliased = work.kindOf(right) === HK_SEQ;
          const clsNode = aliased ? asNodeId(work.slotB(right)) : right;
          const checked = work.kindOf(clsNode) === HK_GLOBAL_GET && (work.flagsOf(clsNode) & FLAG_TDZ_CHECK) !== 0;
          const clsDef = checked ? NO_DEF : this.staticClassDefOfExpr(clsNode);
          if (clsDef !== NO_DEF) {
            const left = asExprId(this.rewriteNode(asNodeId(work.slotA(id))));
            const keep = aliased ? asExprId(this.rewriteNode(asNodeId(work.slotA(right)))) : undefined;
            const resTy = this.ensureValidExprType(work.typeOf(id));
            const test = withNodeOrigin(work, id, (): ExprId => {
              if (keep === undefined) return this.ed.instanceofClass(resTy, left, clsDef);
              if (canDelayRead(work, left)) return this.ed.seq(resTy, keep, this.ed.instanceofClass(resTy, left, clsDef));
              const leftTy = this.ensureValidExprType(inferExprType(work, left));
              const held = work.addBind(`$instanceof${this.synthSeq++}`, leftTy, BIND_TEMP);
              return this.ed.blockExpr(resTy, [this.ed.letStmt(held, left, VAR_CONST), this.ed.exprStmt(keep)],
                this.ed.instanceofClass(resTy, this.ed.localGet(leftTy, held), clsDef));
            });
            if (aliased) work.freeNode(clsNode);
            work.freeNode(right);
            work.freeNode(id);
            return test;
          }
        }
        mapChildrenInPlace(work, id, (c) => this.rewriteNode(c));
        return id;
      }

      case HK_NEW_DIRECT: {
        const checked = (work.flagsOf(id) & FLAG_TDZ_CHECK) !== 0;
        if (checked) work.setFlags(id, work.flagsOf(id) & ~(FLAG_TDZ_CHECK | FLAG_TDZ_EARLY));
        mapChildrenInPlace(work, id, (c) => this.rewriteNode(c));
        if (checked) {
          const guard = this.classReadyGuard(asDefRef(work.slotA(id)));
          if (guard !== undefined) {
            return withNodeOrigin(work, id, () =>
              this.ed.blockExpr(this.ensureValidExprType(work.typeOf(id)), [guard], asExprId(id)));
          }
        }
        return id;
      }

      // Class name reference in value position (e.g. `const C = MyClass`, argument, return) -> replaced by the class's @new factory closure.
      case TK_IDENT:
      case HK_GLOBAL_GET: {
        const clsDef = this.staticClassDefOfExpr(id);
        if (clsDef !== NO_DEF) {
          const closureExpr = this.emitClassValueClosure(clsDef, id);
          work.freeNode(id);
          return closureExpr;
        }
        return id;
      }

      default:
        mapChildrenInPlace(work, id, (c) => this.rewriteNode(c));
        return id;
    }
  }

  private rewriteFnParameterInit(fnNode: NodeId): void {
    const rawDef = this.work.slotA(fnNode);
    if (rawDef <= 0) return;
    const ref = asDefRef(rawDef);
    if (!isLocalDefRef(ref)) return;
    const dIdx = defRefIndex(ref);
    if (dIdx < 0 || dIdx >= this.work.declCount || this.rewrittenParamInits.has(dIdx)) return;
    const init = this.work.getDecl(dIdx).parameterInit;
    if (init === NO_NODE) return;
    this.rewrittenParamInits.add(dIdx);
    const nextInit = asStmtId(this.rewriteNode(init));
    if (nextInit !== init) this.work.setDeclParameterInit(ref, nextInit);
  }
}

/**
 * Takes the parameter list off a function node shell: returns the parameter bindings (in order; after t4 parameter nodes are all TK_IDENT, defaults moved into the body and marked
 * BIND_FLAG_HAS_DEFAULT on the binding) and releases the parameter nodes. Write them into the declaration's SEC_PARAMS right where the shell is stripped (writeDeclParams).
 */
export function takeShellParams(work: WorkSeg, fnNode: NodeId): BindingId[] {
  const out: BindingId[] = [];
  const len = readHeadSliceLen(work, fnNode);
  for (let i = 1; i < len; i++) {
    const p = readHeadSliceAt(work, fnNode, i);
    if (p === NO_NODE) continue;
    if (work.kindOf(p) !== TK_IDENT) throw new Error(`t6: parameter ${i - 1} of function node #${fnNode} is not an identifier after t4`);
    out.push(asBindingId(work.slotA(p)));
    work.freeNode(p);
  }
  return out;
}

/** SEC_PARAMS of declaration def (written where the shell is stripped or a function declaration is synthesized) */
export function writeDeclParams(work: WorkSeg, def: DefRef, params: readonly BindingId[]): void {
  work.setDeclParams(defRefIndex(def), params);
}

export function runT6Classes(
  work: WorkSeg,
  opts: T6ClassesOptions = {},
): void {
  const pass = new T6ClassesPass(work, opts);
  pass.run();
}
