// @typelith/compiler/fe shared base of t5-bind: configuration and statistics, synthetic temporaries, shared helpers for declaration refs / type imports,
// the traversal entry run(), and member access resolution (#private reads and writes, `#x in o`, super.x, delete). Container constructs are in
// t5-containers.ts (T5Containers), call typing in t5-calls.ts (T5Binder).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import type { RegExpValidator } from "../../host.ts";
import { libAliasesOf } from "../../assemble/stdlib.ts";
import { NO_DEF, NO_NODE, NO_TYPE, asBindingId, asDefRef, asExprId, asNodeId, asStmtId, asStrId, splitDefKey, type DefKey, type DefRef, type ExprId, type LocalTypeId, type NodeId, type StmtId, type ModuleKey, type StrId, type BindingId } from "../../../hir/ids.ts";
import {
  withNodeOrigin, inferExprType, readHeadSliceAt, readHeadSliceLen,
  readElemIndex, readElemObject, readPropNameId, readPropObject, createHirEditor, createTirBuilder, type HirEditor,
  type TirNodeBuilder,
} from "../../../hir/tree/ops.ts";
import {
  HK_ELEM, HK_GLOBAL_GET, HK_PROP, TK_IDENT, TK_FUNC_DECL, VAR_CONST, BOP_INSTANCEOF, BOP_EQ,
  CONV_CHECK, CONV_COERCE, CONV_WIDEN, UOP_NOT, HK_BLOCK, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF,
  FLAG_PROP_SET_PRIVATE, HK_OBJ_PROP, LOP_AND,
} from "../../../hir/schema.ts";
import {
  BIND_CLASS, BIND_FUNC, brandFieldName, DECL_CLASS, DECL_FUNC, DECL_GLOBAL, IMP_CLASS, defRefIndex, type WorkSeg, isLocalDefRef,
  DECL_CTOR, DECL_GETTER, DECL_METHOD, DECL_SETTER, IMP_FUNC, IMP_VALUE, NO_OWNER_DECL, makeLocalDefRef,
  DECL_FIELD,
  DECL_FLAG_AMBIENT, DECL_FLAG_HIDDEN,
  DECL_FLAG_STATIC,
} from "../../../hir/tree/segment.ts";
import type { TypeContext } from "../../../hir/types/template-match.ts";
import { TY_CLASS, TY_MACHINE, MACH_U32, TY_NUMBER, TY_BOOLEAN, TY_STRING, TY_TEMPLATE, TY_LIT, LIT_NUMBER, LIT_STRING, LIT_BOOLEAN, type TypeTable } from "../../../hir/types/types.ts";
import { ForeignTypeImporter, type ProgramIndex, type GlobalDeclEntry } from "../../assemble/program.ts";
import {
  type IntrinsicBindSpec, LANG_DELETE_PROPERTY, LANG_SHADOW_READ, LANG_SPREAD_SET, LANG_THROW_TYPE_ERROR, isByteViewLocalType, lookupIntrinsicBind, type IntrinsicLookup,
} from "./t5-libbind.ts";
import { isStringLikeLocalType, stringIndexValueType } from "../../shared/typemodel.ts";
import {
  lookupPrivateAccessorOrMethodInProgram, lookupStaticPrivateFieldInProgram, resolvePrivateOwnerClassInProgram,
  resolveSuperDeclInProgram, staticDeclTakesThis, superChainIsClosedInProgram,
} from "./t5-members.ts";
import { isClassQualifier, snapshotValue } from "../../shared/eval-order.ts";
import { makeLangCall, type LangCall, type LangItemLookup } from "./t5-lang.ts";
import type { StdBindEnv } from "./t5-stdbind.ts";
import { synthDeclPath } from "../../shared/function-decl.ts";

const EMPTY_LIB_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>(); // detour-ok: shared immutable empty lib-module set

/** A private name with its `#` (TIR spells some without it). */
function hashName(raw: string): string {
  return raw.startsWith("#") ? raw : `#${raw}`;
}

/** The brand flag of a static private field: the flag global, its class node and the field's private name. */
interface StaticBrand {
  readonly flag: DefRef;
  readonly classNode: NodeId;
  readonly privName: string;
}

// ---- 1. Public configuration, statistics and the list of eliminated nodes ----

export interface T5BindOptions {
  readonly validateRegExp?: RegExpValidator | undefined;
  /** Module keys of lib files (`ProjectSpec.libFileSet`): built-in primitives recognize call sites by canonical lib path and import aliases */
  readonly libFiles?: ReadonlySet<ModuleKey> | undefined;
  readonly typeCtx?: TypeContext<LocalTypeId> | undefined;
  /** Ambient lib modules whose calls do not pack rest arguments (when the program has no std, t5-rest.ts) */
  readonly libModules?: ReadonlySet<ModuleKey> | undefined;
  /** Input of lib → std binding (lib module set and std annotation table, t5-stdbind.ts): given when the program closure has std; t5 binds calls / new / reads on the spot */
  readonly stdBind?: StdBindEnv | undefined;
  /**
   * References in this segment to std language items (`@lang`) (given by worker-entry from StdIndex): direct calls of t5-lang.ts (array slice / concat, dictionaries,
   * typed array indexing, template objects, dynamic import, computed-key `in`, the TypeError of a static `#x` brand check)
   */
  readonly langItem?: LangItemLookup | undefined;
}

/** Receiver of a static `#x` (staticPrivateReceiver): statements to evaluate first and the expression that yields the class value after the check */
export interface StaticPrivateRecv {
  readonly setup: readonly StmtId[];
  /** Yields the receiver (the class value) when it is the declaring class, else throws TypeError; just the class value when the receiver is literally that class. Builds a new node per call */
  readonly checked: () => ExprId;
  /** The receiver is literally the declaring class (nothing to evaluate or check) */
  readonly literal: boolean;
}

/** User diagnostics of t5: constant regex failed to compile (TSS1037) or missing Worker entry (TSS1088); pos is a source UTF-8 offset */
export interface T5Diag {
  readonly code: string;
  readonly message: string;
  readonly pos: number;
}

export interface T5BindStats {
  readonly diagnostics: readonly T5Diag[];
}

export interface EnclosingClassFrame {
  readonly classDef: DefKey;
  readonly classRef: DefRef;
  readonly isStaticContext: boolean;
  /**
   * The code being lowered belongs to a static member of this class (static method / accessor / field initializer, including arrows inside): `super.x` looks up a static member of the ancestor,
   * otherwise an instance member. visitClassLike sets it member by member.
   */
  staticMember: boolean;
}

export interface SynthLocal {
  /** A reusable source binding still needs capture/box resolution in T6. */
  readonly sourceName?: StrId;
  readonly bind: BindingId;
  readonly typeId: LocalTypeId;
}

export abstract class T5Base {
  protected readonly work: WorkSeg;
  protected readonly typeTable: TypeTable;
  protected readonly program: ProgramIndex;
  protected readonly opts: T5BindOptions | undefined;
  protected readonly typeCtx: TypeContext<LocalTypeId>;
  protected readonly ed: HirEditor;
  protected readonly tb: TirNodeBuilder;
  /** User diagnostics of this segment */
  protected readonly diagnostics: T5Diag[] = [];

  /** Types of other modules are imported into this segment's table from their TIR segments */
  protected readonly importer: ForeignTypeImporter;
  protected readonly localDeclIndexByPath = new Map<string, number>();
  private localTypeByDef: Map<DefKey, LocalTypeId> | undefined;
  protected readonly localDeclRefByBind = new Map<BindingId, DefRef>();
  protected readonly classStack: EnclosingClassFrame[] = [];
  /** Direct calls to std language items (t5-lang.ts) */
  protected readonly lang: LangCall;
  /** Lookup environment of built-in primitives (module keys of lib files, t5-libbind.ts) */
  protected readonly intrinsicLookup: IntrinsicLookup;

  protected tempSeq = 0;

  constructor(work: WorkSeg, typeTable: TypeTable, program: ProgramIndex, opts: T5BindOptions | undefined) {
    this.work = work;
    this.typeTable = typeTable;
    this.program = program;
    this.importer = new ForeignTypeImporter(program, typeTable);
    this.opts = opts;
    this.typeCtx = opts?.typeCtx ?? typeTable;
    this.ed = createHirEditor(work);
    this.tb = createTirBuilder(work);
    this.lang = makeLangCall(work, typeTable, this.ed, opts?.langItem);
    const libModules = opts?.libFiles ?? opts?.stdBind?.libModules ?? EMPTY_LIB_MODULES;
    this.intrinsicLookup = { libModules, aliases: libAliasesOf(work, libModules) };

    for (let d = 0; d < work.declCount; d++) this.localDeclIndexByPath.set(work.getDecl(d).declPath, d);

    // A block-scoped function declaration (its TK_FUNC_DECL is not a module root) may capture locals: t6-closures
    // turns it into a local closure, so calls to it stay closure calls (not HK_CALL_DIRECT to its declaration).
    const rootFuncDecls = new Set<number>();
    for (let i = 0; i < work.rootCount(); i++) rootFuncDecls.add(work.rootAt(i) as number);
    for (let b = 1; b <= work.bindCount; b++) {
      const bindId = asBindingId(b);
      const rec = work.getBind(bindId);
      const bk = rec.kindAndFlags & 0xff;
      if (bk === BIND_FUNC && rec.ownerOrDef > 0 && isLocalDefRef(asDefRef(rec.ownerOrDef))) {
        const body = work.getDecl(defRefIndex(asDefRef(rec.ownerOrDef))).bodyNode;
        if (body !== NO_NODE && work.kindOf(body) === TK_FUNC_DECL && !rootFuncDecls.has(body as number)) continue;
      }
      if (rec.ownerOrDef > 0) {
        this.localDeclRefByBind.set(bindId, asDefRef(rec.ownerOrDef));
      } else if (bk === BIND_FUNC || bk === BIND_CLASS) {
        const dIdx = this.localDeclIndexByPath.get(rec.name);
        if (dIdx !== undefined) this.localDeclRefByBind.set(bindId, makeLocalDefRef(dIdx));
      }
    }
  }

  // Declaration bodies can also occur inside the module tree (e.g. a constructor in its class).
  protected readonly pendingDeclBodies = new Map<NodeId, DefRef[]>();
  protected readonly visitedParamInits = new Set<number>();
  /** Brand flags of static private fields, by `<class DefKey> <#name>`: undefined = not decided yet, null = none needed. */
  private readonly staticBrands = new Map<string, StaticBrand | null>(); // detour-ok: t5-local decisions spliced into the class slices at the end of run()
  protected readonly classNodes = new Map<DefRef, NodeId>();
  /** The declarations of the literal classes this pass made, for t6: they join the module's roots at the end of run(). */
  protected readonly synthClasses: NodeId[] = [];

  run(): T5BindStats {
    const work = this.work;
    for (let j = 0; j < work.declCount; j++) {
      const body = work.getDecl(j).bodyNode;
      if (body === NO_NODE) continue;
      const refs = this.pendingDeclBodies.get(body);
      if (refs) refs.push(makeLocalDefRef(j));
      else this.pendingDeclBodies.set(body, [makeLocalDefRef(j)]);
    }
    const rCount = work.rootCount();
    if (rCount > 0) {
      const nextRoots: NodeId[] = [];
      for (let i = 0; i < rCount; i++) {
        const r = work.rootAt(i);
        nextRoots.push(r !== NO_NODE ? this.visitNode(r) : NO_NODE);
      }
      work.setRoots(nextRoots);
    }

    for (const [body, refs] of this.pendingDeclBodies) {
      const decl = work.getDecl(defRefIndex(refs[0]!));
      const pushed = this.pushDeclClassContextIfNeeded(decl);
      try {
        for (const ref of refs) {
          const dIdx = defRefIndex(ref);
          if (this.visitedParamInits.has(dIdx)) continue;
          const init = work.getDecl(dIdx).parameterInit;
          if (init !== NO_NODE) {
            this.visitedParamInits.add(dIdx);
            const nextInit = asStmtId(this.visitNode(init));
            if (nextInit !== init) work.setDeclParameterInit(ref, nextInit);
          }
        }
        this.visitNode(body);
      } finally {
        if (pushed) this.classStack.pop();
      }
    }
    for (let j = 0; j < work.declCount; j++) {
      if (this.visitedParamInits.has(j)) continue;
      const decl = work.getDecl(j);
      if (decl.parameterInit === NO_NODE) continue;
      this.visitedParamInits.add(j);
      const pushed = this.pushDeclClassContextIfNeeded(decl);
      try {
        const nextInit = asStmtId(this.visitNode(decl.parameterInit));
        if (nextInit !== decl.parameterInit) work.setDeclParameterInit(makeLocalDefRef(j), nextInit);
      } finally {
        if (pushed) this.classStack.pop();
      }
    }
    this.installStaticBrands();
    for (const decl of this.synthClasses) work.addRoot(decl);

    return { diagnostics: this.diagnostics };
  }

  /**
   * The brand flag of static private field `privName` of class `ownerDef`, or undefined when `o === C` alone is exact.
   * ECMA-262 adds a static private field's brand to C when its `static #x` element is defined (after its initializer ran), in the
   * order of the static elements; methods and accessors are on C before any static element runs. So `#x in C` can only be false
   * on C itself while static code at or before `static #x` runs: a static block, a static field initializer that is not a
   * literal (it may call into the class), or the field's own initializer. Only then does the field get a 1-bit flag (a module
   * global: false when the class definition starts, true right after the field is defined); every other class keeps `o === C`.
   */
  private staticBrandFlag(ownerDef: DefKey, privName: string): DefRef | undefined {
    const key = `${ownerDef} ${privName}`;
    let entry = this.staticBrands.get(key);
    if (entry === undefined) {
      entry = this.decideStaticBrand(ownerDef, privName);
      this.staticBrands.set(key, entry);
    }
    return entry?.flag;
  }

  private decideStaticBrand(ownerDef: DefKey, privName: string): StaticBrand | null {
    const work = this.work;
    const field = lookupStaticPrivateFieldInProgram(this.program, ownerDef, privName);
    const cls = this.program.decls.resolveAndGet(ownerDef);
    if (field === undefined || cls === undefined || cls.moduleKey !== work.moduleKey || field.moduleKey !== work.moduleKey) return null;
    const classNode = this.classNodes.get(makeLocalDefRef(cls.declIndex));
    if (classNode === undefined) return null;
    const literal = (n: NodeId): boolean => {
      const k = work.kindOf(n);
      return k === HK_LIT_NUM || k === HK_LIT_STR || k === HK_LIT_BOOL || k === HK_LIT_NULL || k === HK_LIT_UNDEF;
    };
    const runsCode = (member: NodeId): boolean => {
      const init = work.slotA(member) as NodeId;
      return init !== NO_NODE && !literal(init);
    };
    let early = false;
    const len = readHeadSliceLen(work, classNode);
    for (let i = 1; i < len; i++) {
      const member = readHeadSliceAt(work, classNode, i);
      if (member === NO_NODE) continue;
      const k = work.kindOf(member);
      if (k === HK_BLOCK) { early = true; continue; }
      if (k !== HK_OBJ_PROP || (work.flagsOf(member) & DECL_FLAG_STATIC) === 0) continue;
      early ||= runsCode(member);
      if (!this.isStaticFieldMember(member, privName)) continue;
      if (!early) return null;
      const name = brandFieldName(privName);
      const path = synthDeclPath(work, `${work.getDecl(cls.declIndex).declPath}.${name}$`);
      const flag = work.addDecl(path, name, DECL_GLOBAL, this.typeTable.internBoolean());
      return { flag, classNode, privName };
    }
    return null;
  }

  /** Whether class slice member `member` is the element `static <privName>` (its field node). */
  private isStaticFieldMember(member: NodeId, privName: string): boolean {
    const work = this.work;
    return work.kindOf(member) === HK_OBJ_PROP && (work.flagsOf(member) & DECL_FLAG_STATIC) !== 0 &&
      work.strings.get(asStrId(work.slotB(member))) === privName;
  }

  /** Splice each brand flag into its class's static elements: cleared first, set right after its `static #x` element. */
  private installStaticBrands(): void {
    const work = this.work;
    const boolTy = this.typeTable.internBoolean();
    const byClass = new Map<NodeId, StaticBrand[]>(); // detour-ok: group this module's brand flags by class node
    for (const entry of this.staticBrands.values()) {
      if (entry === null) continue;
      let list = byClass.get(entry.classNode);
      if (list === undefined) byClass.set(entry.classNode, list = []);
      list.push(entry);
    }
    const write = (flag: DefRef, value: boolean): NodeId =>
      this.ed.block([this.ed.exprStmt(this.ed.globalSet(boolTy, flag, this.ed.litBool(boolTy, value)))]) as NodeId;
    for (const [classNode, flags] of byClass) {
      const len = readHeadSliceLen(work, classNode);
      const next: NodeId[] = [readHeadSliceAt(work, classNode, 0), ...flags.map(f => write(f.flag, false))];
      for (let i = 1; i < len; i++) {
        const member = readHeadSliceAt(work, classNode, i);
        next.push(member);
        for (const f of flags) if (member !== NO_NODE && this.isStaticFieldMember(member, f.privName)) next.push(write(f.flag, true));
      }
      work.replaceSliceNodes(classNode, next);
    }
  }

  protected pushDeclClassContextIfNeeded(decl: { readonly kind: number; readonly flags: number; readonly ownerDecl: number }): boolean {
    if (
      decl.kind !== DECL_METHOD && decl.kind !== DECL_CTOR &&
      decl.kind !== DECL_GETTER && decl.kind !== DECL_SETTER && decl.kind !== DECL_FIELD
    ) {
      return false;
    }
    // The class of a class member is its ownerDecl.
    if (decl.ownerDecl === NO_OWNER_DECL) return false;
    const classRef = makeLocalDefRef(decl.ownerDecl);
    const classDef = this.program.decls.canonicalDefKey(this.work.resolveDefKey(classRef));
    this.classStack.push({
      classDef,
      classRef,
      // only a static field initializer's `this` is statically the class; a static method's or accessor's `this` is the
      // class it is called through (its receiver)
      isStaticContext: (decl.flags & DECL_FLAG_STATIC) !== 0 && decl.kind === DECL_FIELD,
      staticMember: (decl.flags & DECL_FLAG_STATIC) !== 0,
    });
    return true;
  }

  protected snapshot(value: ExprId, stmts: StmtId[], ty = inferExprType(this.work, value), prefix = "snapshot"): SynthLocal {
    const tmp = this.work.allocTemp(`t5_${prefix}`, this.tempSeq++, ty === NO_TYPE ? this.typeTable.internUnknown() : ty);
    stmts.push(this.ed.letStmt(tmp.bind, value, VAR_CONST));
    return tmp;
  }

  protected holdValue(value: ExprId, setup: StmtId[], prefix: string): ExprId {
    return snapshotValue(this.work, value, v => this.readTemp(this.snapshot(v, setup, inferExprType(this.work, v), prefix)));
  }

  protected readTemp(tmp: SynthLocal, overrideType?: LocalTypeId): ExprId {
    if (tmp.sourceName !== undefined) return this.tb.ident(overrideType ?? tmp.typeId, tmp.bind, tmp.sourceName);
    return this.ed.localGet(overrideType ?? tmp.typeId, tmp.bind);
  }

  protected ensureLocalTypeForDecl(decl: GlobalDeclEntry): LocalTypeId {
    if (decl.moduleKey === this.work.moduleKey) return decl.localTypeId;
    let byDef = this.localTypeByDef;
    if (byDef === undefined) {
      byDef = new Map<DefKey, LocalTypeId>();
      for (let i = 0; i < this.work.importCount; i++) {
        const imp = this.work.getImport(i);
        const key = this.program.decls.canonicalDefKey(imp.defKey);
        if (imp.localTypeId !== NO_TYPE && !byDef.has(key)) byDef.set(key, imp.localTypeId);
      }
      this.localTypeByDef = byDef;
    }
    const cached = byDef.get(decl.defKey);
    if (cached !== undefined) return cached;
    if (decl.localTypeId !== NO_TYPE) {
      const mapped = this.importer.importType(decl.moduleKey, decl.localTypeId);
      if (mapped !== NO_TYPE) { byDef.set(decl.defKey, mapped); return mapped; }
    }
    return this.typeTable.internUnknown();
  }

  protected ensureDefRefForDecl(decl: GlobalDeclEntry): DefRef {
    if (decl.moduleKey === this.work.moduleKey) return makeLocalDefRef(decl.declIndex);
    const localTy = this.ensureLocalTypeForDecl(decl);
    const impKind =
      decl.kind === DECL_FUNC || decl.kind === DECL_METHOD || decl.kind === DECL_GETTER || decl.kind === DECL_SETTER
        ? IMP_FUNC
        : decl.kind === DECL_CLASS ? IMP_CLASS : IMP_VALUE;
    return this.work.addImport(decl.moduleKey, decl.declPath, impKind, localTy);
  }

  protected ensureDefRefForKey(defKey: DefKey, impKind: number = IMP_CLASS): DefRef {
    const canon = this.program.decls.canonicalDefKey(defKey);
    const decl = this.program.decls.resolveAndGet(canon);
    if (decl !== undefined) return this.ensureDefRefForDecl(decl);
    const { moduleKey, declPath } = splitDefKey(canon);
    if (moduleKey === this.work.moduleKey) {
      const idx = this.localDeclIndexByPath.get(declPath);
      if (idx !== undefined) return makeLocalDefRef(idx);
    }
    return this.work.addImport(moduleKey, declPath, impKind, NO_TYPE);
  }

  protected lookupSpec(defKey: DefKey): IntrinsicBindSpec | undefined {
    return lookupIntrinsicBind(defKey, this.program.decls, this.intrinsicLookup);
  }

  /** `o[k]` with a dynamic key reads / writes o's own properties at run time (`@lang getProperty / setProperty`). */
  protected hasStringIndex(typeId: LocalTypeId): boolean {
    return stringIndexValueType(this.typeTable, this.program, this.work.moduleKey, this.importer, typeId) !== undefined;
  }

  protected isByteViewType(typeId: LocalTypeId): boolean {
    return isByteViewLocalType(this.typeTable, this.program, this.intrinsicLookup, typeId);
  }

  protected ensureStringExpr(exprId: ExprId): ExprId {
    if (isStringLikeLocalType(this.typeTable, inferExprType(this.work, exprId))) return exprId;
    return this.coerceExpr(this.typeTable.internString(), exprId);
  }

  protected coerceExpr(target: LocalTypeId, expr: ExprId, defaultHint = false): ExprId {
    const t = this.typeTable.getType(target);
    if (t?.tag === TY_NUMBER) return this.lang("toNumber", target, [expr]);
    const source = this.typeTable.getType(inferExprType(this.work, expr));
    const inline = (source?.tag === TY_MACHINE && source.machine === MACH_U32) || source?.tag === TY_NUMBER || source?.tag === TY_STRING || source?.tag === TY_BOOLEAN || source?.tag === TY_TEMPLATE
      || (source?.tag === TY_LIT && (source.lit.kind === LIT_NUMBER || source.lit.kind === LIT_STRING || source.lit.kind === LIT_BOOLEAN));
    if (t?.tag === TY_STRING && !inline) return this.lang(defaultHint ? "toPrimitiveDefault" : "toString", target, [expr]);
    return this.ed.convert(target, CONV_COERCE, expr);
  }

  protected visitExpr(id: ExprId): ExprId { return asExprId(this.visitNode(id)); }

  // ---- 3.2 TK_PRIVATE_NAME (read/write, method call, `#x in o`) ----

  protected currentEnclosingClassDef(): DefKey | undefined {
    return this.classStack[this.classStack.length - 1]?.classDef;
  }

  protected normalizeHashPrivateName(privStrId: StrId): string {
    return hashName(this.work.strings.get(privStrId));
  }

  protected resolvePrivateOwnerClass(recvExprOr0: NodeId, privName: string): DefKey {
    const enclosing: DefKey[] = [];
    for (let i = 0; i < this.classStack.length; i++) enclosing.push(this.classStack[i]!.classDef);
    const recvTy = recvExprOr0 !== NO_NODE ? inferExprType(this.work, recvExprOr0) : NO_TYPE;
    return resolvePrivateOwnerClassInProgram(
      this.program, this.typeTable, this.work.moduleKey, enclosing, recvTy, privName,
    );
  }

  protected lookupPrivateAccessorOrMethod(
    ownerDef: DefKey,
    privName: string,
    wantKind: "method" | "getter" | "setter",
  ): GlobalDeclEntry | undefined {
    return lookupPrivateAccessorOrMethodInProgram(this.program, ownerDef, privName, wantKind);
  }

  protected ensureReceiverExpr(rawRecvOr0: NodeId, fallbackClassDef?: DefKey): ExprId {
    if (rawRecvOr0 !== NO_NODE) return this.visitExpr(asExprId(rawRecvOr0));
    const thisTy = fallbackClassDef !== undefined ? this.typeTable.internClass(fallbackClassDef, []) : this.typeTable.internUnknown();
    return this.ed.thisExpr(thisTy);
  }

  /**
   * Receiver of `r.#x` (field, accessor, method): `#x` is the brand of the declaring class. If the static type of r is that class or a subclass it is used as is; otherwise (`unknown`,
   * a union, an `instanceof` narrowing not written into a local read) it is first converted with a check (`HK_CONVERT(CHECK)`: TypeError when not an instance, as JS private names do).
   */
  /** `member`: a private method or accessor; one with a hidden bit (`#m in o` asks for it) is also tested for being there. */
  protected brandCheckedReceiver(recvExpr: ExprId, ownerDef: DefKey, member?: string): ExprId {
    const checked = this.instanceOfOwner(recvExpr, ownerDef);
    const brand = member === undefined ? undefined : this.instanceBrand(ownerDef, member);
    if (brand === undefined) return checked;
    const setup: StmtId[] = [];
    const held = this.snapshot(checked, setup, inferExprType(this.work, checked), "brandOf");
    setup.push(this.privateGuard(this.fieldDefined(ownerDef, this.readTemp(held), brand), member!, "read"));
    return this.ed.blockExpr(held.typeId, setup, this.readTemp(held));
  }

  private instanceOfOwner(recvExpr: ExprId, ownerDef: DefKey): ExprId {
    const t = inferExprType(this.work, recvExpr);
    const e = t !== NO_TYPE ? this.typeTable.getType(t) : undefined;
    if (e !== undefined && e.tag === TY_CLASS) {
      const owner = this.program.decls.canonicalDefKey(ownerDef);
      for (let c: DefKey | undefined = this.program.decls.canonicalDefKey(e.def); c !== undefined; c = this.program.classes.getClass(c)?.superDef) {
        if (this.program.decls.canonicalDefKey(c) === owner) return recvExpr;
      }
    }
    return this.ed.convert(this.typeTable.internClass(ownerDef, []), CONV_CHECK, recvExpr);
  }

  /** `#x` is a static private member (field, accessor or method) of ownerDef */
  protected isStaticPrivate(ownerDef: DefKey, privName: string): boolean {
    if (lookupStaticPrivateFieldInProgram(this.program, ownerDef, privName) !== undefined) return true;
    for (const kind of ["method", "getter", "setter"] as const) {
      const d = this.lookupPrivateAccessorOrMethod(ownerDef, privName, kind);
      if (d !== undefined) return (d.flags & DECL_FLAG_STATIC) !== 0;
    }
    return false;
  }

  /** Class value of classDef (class reference; t6-classes turns class references in value position into class values, typed as `typeof C`) */
  protected classValueExpr(classDef: DefKey): ExprId {
    return this.ed.globalGet(this.typeTable.internClass(classDef, []), this.ensureDefRefForKey(classDef, IMP_CLASS));
  }

  /**
   * Receiver of a static `#x`: the JS static private brand is the class itself, so the receiver must be === the declaring class C (access through a subclass, or
   * through `this` in an inherited static method, throws TypeError). A receiver that is literally C (the class name) is neither evaluated nor checked; otherwise it is evaluated into a temporary first
   * and checked() is `{ if (!($r === C)) throwTypeError(…); $r }`. Never applies the instance `CONV_CHECK<class(C)>` and never drops evaluation of the receiver.
   */
  protected staticPrivateReceiver(rawRecv: NodeId, ownerDef: DefKey, privName: string, verb: "read" | "write"): StaticPrivateRecv {
    const work = this.work;
    const owner = this.program.decls.canonicalDefKey(ownerDef);
    // A field that static code may touch before its element is defined: not there yet, as on any other object.
    const flag = lookupStaticPrivateFieldInProgram(this.program, ownerDef, privName) !== undefined ? this.staticBrandFlag(ownerDef, privName) : undefined;
    const boolTy = this.typeTable.internBoolean();
    const guard = (test: ExprId): StmtId => this.privateGuard(test, privName, verb);
    if (rawRecv !== NO_NODE) {
      const k = work.kindOf(rawRecv);
      let ref: DefRef | undefined;
      if (k === TK_IDENT && (work.getBind(asBindingId(work.slotA(rawRecv))).kindAndFlags & 0xff) === BIND_CLASS) {
        ref = this.localDeclRefByBind.get(asBindingId(work.slotA(rawRecv)));
      } else if (k === HK_GLOBAL_GET) {
        ref = asDefRef(work.slotA(rawRecv));
      }
      if (ref !== undefined && ref !== NO_DEF && this.program.decls.canonicalDefKey(work.resolveDefKey(ref)) === owner) {
        work.freeNode(rawRecv); // a class name: one node, nothing to evaluate
        if (flag === undefined) return { setup: [], checked: () => this.classValueExpr(ownerDef), literal: true };
        const checked = (): ExprId => {
          const value = this.classValueExpr(ownerDef);
          return this.ed.blockExpr(work.typeOf(value), [guard(this.ed.globalGet(boolTy, flag))], value);
        };
        return { setup: [], checked, literal: false };
      }
    }
    const recv = this.ensureReceiverExpr(rawRecv, ownerDef);
    const recvTy = inferExprType(work, recv);
    const tmp = this.work.allocTemp("t5_privStatic", this.tempSeq++, recvTy !== NO_TYPE ? recvTy : this.typeTable.internUnknown());
    return {
      setup: [this.ed.letStmt(tmp.bind, recv, VAR_CONST)],
      checked: (): ExprId => {
        // `{ if (!($r === C)) throwTypeError(msg); $r }`: the result is the receiver itself (its static type, such as `typeof C`), not a class reference (instance type class(C))
        const isClass = this.ed.binary(boolTy, BOP_EQ, this.readTemp(tmp), this.classValueExpr(ownerDef));
        const test = flag === undefined ? isClass : this.ed.logical(boolTy, LOP_AND, isClass, this.ed.globalGet(boolTy, flag));
        return this.ed.blockExpr(tmp.typeId, [guard(test)], this.readTemp(tmp));
      },
      literal: false,
    };
  }

  private privateGuard(test: ExprId, name: string, verb: "read" | "write"): StmtId {
    const msg = this.ed.litStr(this.typeTable.internString(), `Cannot ${verb} private member ${name} from an object whose class did not declare it`);
    const fail = this.opts?.langItem?.(this.work, this.typeTable, LANG_THROW_TYPE_ERROR) !== undefined
      ? this.ed.exprStmt(this.lang(LANG_THROW_TYPE_ERROR, this.typeTable.internNever(), [msg]))
      : this.ed.throwStmt(msg);
    return this.ed.ifStmt(this.ed.unary(this.typeTable.internBoolean(), UOP_NOT, test), fail);
  }

  private instanceBrand(owner: DefKey, name: string): StrId | undefined {
    const field = this.program.decls.ownMember(owner, brandFieldName(name), [DECL_FIELD], "instance");
    return field !== undefined && (field.flags & DECL_FLAG_HIDDEN) !== 0 ? this.work.internStr(field.name) : undefined;
  }

  private fieldDefined(owner: DefKey, recv: ExprId, brand: StrId): ExprId {
    const bool = this.typeTable.internBoolean();
    const instance = this.ed.convert(this.typeTable.internClass(owner, []), CONV_CHECK, recv);
    const mark = this.ed.prop(this.typeTable.internUnknown(), instance, brand, FLAG_PROP_SET_PRIVATE);
    return this.ed.binary(bool, BOP_EQ, mark, this.ed.litBool(bool, true));
  }

  protected lowerPrivateNameRead(id: NodeId): ExprId {
    const work = this.work;
    const resTy = work.typeOf(id);
    const rawRecv = asNodeId(work.slotA(id));
    const privName = this.normalizeHashPrivateName(asStrId(work.slotB(id)));
    const ownerDef = this.resolvePrivateOwnerClass(rawRecv, privName);
    const staticField = lookupStaticPrivateFieldInProgram(this.program, ownerDef, privName);
    const method = this.lookupPrivateAccessorOrMethod(ownerDef, privName, "method");
    if (method !== undefined) {
      const out = withNodeOrigin(work, id, (): ExprId => {
        const value = this.ed.closure(resTy, this.ensureDefRefForDecl(method), []);
        if ((method.flags & DECL_FLAG_STATIC) !== 0) {
          const r = this.staticPrivateReceiver(rawRecv, ownerDef, privName, "read");
          return r.literal ? value : this.ed.blockExpr(resTy, [...r.setup, this.ed.exprStmt(r.checked())], value);
        }
        const recv = this.ensureReceiverExpr(rawRecv, ownerDef);
        return this.ed.seq(resTy, this.ed.convert(this.typeTable.internClass(ownerDef, []), CONV_CHECK, recv), value);
      });
      work.freeNode(id);
      return out;
    }
    const getterDecl = this.lookupPrivateAccessorOrMethod(ownerDef, privName, "getter");
    if (staticField !== undefined || (getterDecl !== undefined && (getterDecl.flags & DECL_FLAG_STATIC) !== 0)) {
      const out = withNodeOrigin(work, id, (): ExprId => {
        const r = this.staticPrivateReceiver(rawRecv, ownerDef, privName, "read");
        let value: ExprId;
        if (staticField !== undefined) {
          const read = this.ed.globalGet(resTy, this.ensureDefRefForDecl(staticField));
          value = r.literal ? read : this.ed.seq(resTy, r.checked(), read);
        } else {
          const getterRef = this.ensureDefRefForDecl(getterDecl!);
          value = staticDeclTakesThis(this.typeTable, getterDecl!, this.ensureLocalTypeForDecl(getterDecl!))
            ? this.ed.callDirectThis(resTy, getterRef, r.checked(), [])
            : r.literal ? this.ed.callDirect(resTy, getterRef, []) : this.ed.seq(resTy, r.checked(), this.ed.callDirect(resTy, getterRef, []));
        }
        return r.setup.length > 0 ? this.ed.blockExpr(resTy, r.setup, value) : value;
      });
      work.freeNode(id);
      return out;
    }

    const out = withNodeOrigin(work, id, (): ExprId => {
      const recvExpr = this.brandCheckedReceiver(this.ensureReceiverExpr(rawRecv, ownerDef), ownerDef, privName);
      if (getterDecl !== undefined) return this.ed.callDirect(resTy, this.ensureDefRefForDecl(getterDecl), [recvExpr]);
      const brand = this.instanceBrand(ownerDef, privName);
      const read = (recv: ExprId): ExprId => this.ed.prop(resTy, recv, work.internStr(privName), FLAG_PROP_SET_PRIVATE);
      if (brand === undefined) return read(recvExpr);
      const setup: StmtId[] = [];
      const held = this.snapshot(recvExpr, setup);
      setup.push(this.privateGuard(this.fieldDefined(ownerDef, this.readTemp(held), brand), privName, "read"));
      return this.ed.blockExpr(resTy, setup, read(this.readTemp(held)));
    });

    work.freeNode(id);
    return out;
  }

  protected lowerPrivateNameWrite(assignId: NodeId, rawRecv: NodeId, name: StrId, rhsExpr: ExprId, resTy: LocalTypeId): ExprId {
    const work = this.work;
    const privName = this.normalizeHashPrivateName(name);
    const ownerDef = this.resolvePrivateOwnerClass(rawRecv, privName);
    const staticField = lookupStaticPrivateFieldInProgram(this.program, ownerDef, privName);
    const setterDecl = this.lookupPrivateAccessorOrMethod(ownerDef, privName, "setter");
    if (staticField !== undefined || (setterDecl !== undefined && (setterDecl.flags & DECL_FLAG_STATIC) !== 0)) {
      // JS order: the receiver, the value, then the brand check and the write
      const out = withNodeOrigin(work, assignId, (): ExprId => {
        const r = this.staticPrivateReceiver(rawRecv, ownerDef, privName, "write");
        const valTy0 = resTy !== NO_TYPE ? resTy : inferExprType(work, rhsExpr);
        const valTy = valTy0 !== NO_TYPE ? valTy0 : this.typeTable.internUnknown();
        const valTmp = this.work.allocTemp("t5_privSetVal", this.tempSeq++, valTy);
        const stmts: StmtId[] = [...r.setup, this.ed.letStmt(valTmp.bind, rhsExpr, VAR_CONST)];
        if (staticField !== undefined) {
          if (!r.literal) stmts.push(this.ed.exprStmt(r.checked()));
          stmts.push(this.ed.exprStmt(this.ed.globalSet(valTy, this.ensureDefRefForDecl(staticField), this.readTemp(valTmp))));
        } else {
          const setterRef = this.ensureDefRefForDecl(setterDecl!);
          const voidTy = this.typeTable.internVoid();
          if (staticDeclTakesThis(this.typeTable, setterDecl!, this.ensureLocalTypeForDecl(setterDecl!))) {
            stmts.push(this.ed.exprStmt(this.ed.callDirectThis(voidTy, setterRef, r.checked(), [this.readTemp(valTmp)])));
          } else {
            if (!r.literal) stmts.push(this.ed.exprStmt(r.checked()));
            stmts.push(this.ed.exprStmt(this.ed.callDirect(voidTy, setterRef, [this.readTemp(valTmp)])));
          }
        }
        return this.ed.blockExpr(valTy, stmts, this.readTemp(valTmp));
      });
      work.freeNode(assignId);
      return out;
    }

    const out = withNodeOrigin(work, assignId, (): ExprId => {
      const recv = this.ensureReceiverExpr(rawRecv, ownerDef);
      const brand = this.instanceBrand(ownerDef, privName);
      const write = (obj: ExprId, value: ExprId): ExprId =>
        this.ed.propSet(resTy, this.brandCheckedReceiver(obj, ownerDef), work.internStr(privName), value, NO_TYPE, FLAG_PROP_SET_PRIVATE);
      if (setterDecl === undefined && brand === undefined) return write(recv, rhsExpr);

      // Evaluate the reference and RHS before PrivateSet checks the receiver.
      const stmts: StmtId[] = [];
      const held = this.snapshot(recv, stmts);
      const val = this.snapshot(rhsExpr, stmts, resTy !== NO_TYPE ? resTy : inferExprType(work, rhsExpr));
      if (brand !== undefined) stmts.push(this.privateGuard(this.fieldDefined(ownerDef, this.readTemp(held), brand), privName, "write"));
      const set = setterDecl === undefined ? write(this.readTemp(held), this.readTemp(val))
        : this.ed.callDirect(this.typeTable.internVoid(), this.ensureDefRefForDecl(setterDecl),
          [this.brandCheckedReceiver(this.readTemp(held), ownerDef), this.readTemp(val)]);
      stmts.push(this.ed.exprStmt(set));
      return this.ed.blockExpr(val.typeId, stmts, this.readTemp(val));
    });

    work.freeNode(assignId);
    return out;
  }

  protected lowerPrivateInBrandCheck(binId: NodeId, privNodeId: NodeId, rawObjExpr: ExprId): ExprId {
    const work = this.work;
    const privName = this.normalizeHashPrivateName(asStrId(work.slotB(privNodeId)));
    const ownerDef = this.resolvePrivateOwnerClass(NO_NODE, privName);
    const out = withNodeOrigin(work, binId, (): ExprId => {
      const boolTy = work.typeOf(binId) !== NO_TYPE ? work.typeOf(binId) : this.typeTable.internBoolean();
      const objExpr = this.visitExpr(rawObjExpr);
      // a static `#x` is in the class itself only (`o === C`); an instance one in its instances
      if (this.isStaticPrivate(ownerDef, privName)) {
        const isClass = this.ed.binary(boolTy, BOP_EQ, objExpr, this.classValueExpr(ownerDef));
        const flag = this.staticBrandFlag(ownerDef, privName);
        return flag === undefined ? isClass : this.ed.logical(boolTy, LOP_AND, isClass, this.ed.globalGet(boolTy, flag));
      }
      const brand = this.instanceBrand(ownerDef, privName);
      const isInstance = (o: ExprId): ExprId => this.ed.binary(boolTy, BOP_INSTANCEOF, o, this.classValueExpr(ownerDef));
      if (brand === undefined) return isInstance(objExpr);
      const setup: StmtId[] = [];
      const held = this.snapshot(objExpr, setup, inferExprType(work, objExpr), "brandOf");
      const defined = this.fieldDefined(ownerDef, this.readTemp(held), brand);
      return this.ed.blockExpr(boolTy, setup, this.ed.logical(boolTy, LOP_AND, isInstance(this.readTemp(held)), defined));
    });
    work.freeNode(privNodeId);
    work.freeNode(binId);
    return out;
  }

  // ---- 3.3 TK_SUPER_PROP & TK_DELETE ----
  /**
   * Target of `super.x`: inside a static member (staticMember of the current class frame) the ancestor's static member, else its instance member.
   */
  protected resolveSuperMemberTarget(propName: string, wantKind: "method" | "getter" | "setter"): {
    readonly targetId: number;
    readonly decl: GlobalDeclEntry | undefined;
  } {
    const callerIsStatic = this.classStack[this.classStack.length - 1]?.staticMember === true;
    const decl = resolveSuperDeclInProgram(this.program, this.currentEnclosingClassDef(), propName, wantKind, callerIsStatic);
    if (decl !== undefined) return { targetId: this.ensureDefRefForDecl(decl) as number, decl };
    return { targetId: this.work.internStr(propName) as number, decl: undefined };
  }

  /**
   * `super.m(…)` / `super.x` / `super.x = v` with the resolved target: HK_CALL_SUPER on the receiver. A static target is
   * a direct call (static members have no self) — with the receiver (`this`, the class value) when it uses `this`,
   * without it otherwise.
   */
  protected superMemberCall(
    resTy: LocalTypeId, recvExpr: ExprId, targetId: number, decl: GlobalDeclEntry | undefined, args: readonly ExprId[],
    targs: readonly LocalTypeId[] = [],
  ): ExprId {
    if (decl !== undefined && (decl.flags & DECL_FLAG_STATIC) !== 0) {
      const ref = asDefRef(targetId);
      if (staticDeclTakesThis(this.typeTable, decl, this.ensureLocalTypeForDecl(decl))) return this.ed.callDirectThis(resTy, ref, recvExpr, args, targs);
      this.work.freeNode(recvExpr);
      return this.ed.callDirect(resTy, ref, args, targs);
    }
    return this.ed.callSuper(resTy, recvExpr, targetId, args, targs);
  }

  /**
   * `super.m(…)` naming a member no class on the closed base chain implements (superChainIsClosedInProgram): the
   * arguments are evaluated, then the call throws a TypeError, as a call of undefined does. Without std in the program
   * (front-end-only corpora, unit tests) the message string itself is thrown.
   */
  protected throwNotAFunction(resTy: LocalTypeId, setup: StmtId[], args: readonly ExprId[], what: string): ExprId {
    for (const a of args) setup.push(this.ed.exprStmt(a));
    const msg = this.ed.litStr(this.typeTable.internString(), `${what} is not a function`);
    if (this.opts?.langItem?.(this.work, this.typeTable, LANG_THROW_TYPE_ERROR) !== undefined) {
      return this.ed.blockExpr(resTy, setup, this.lang(LANG_THROW_TYPE_ERROR, this.typeTable.internNever(), [msg]));
    }
    setup.push(this.ed.throwStmt(msg));
    return this.ed.blockExpr(resTy, setup, this.ed.litUndef(this.typeTable.internUndefined()));
  }

  protected staticSuperValue(decl: GlobalDeclEntry, ty: LocalTypeId, fallback: ExprId): ExprId {
    if ((decl.flags & DECL_FLAG_STATIC) === 0 || !this.opts?.stdBind) return fallback;
    const home = this.currentEnclosingClassDef();
    const base = home === undefined ? undefined : this.program.classes.getClass(home)?.superDef;
    if (base === undefined) return fallback;
    return this.lang(LANG_SHADOW_READ, ty, [this.classValueExpr(base), this.ed.litStr(this.typeTable.internString(), decl.name), fallback]);
  }

  protected lowerSuperPropRead(id: NodeId): ExprId {
    const work = this.work;
    const resTy = work.typeOf(id);
    const rawRecv = asNodeId(work.slotA(id));
    const propName = work.strings.get(asStrId(work.slotB(id)));
    const enclosing = this.currentEnclosingClassDef();
    const { targetId, decl } = this.resolveSuperMemberTarget(propName, "getter");
    // The `constructor` of the base prototype is no declared member. (In a static member `super` is the base class, whose `constructor` is Function.)
    const base = enclosing === undefined ? undefined : this.program.classes.getClass(enclosing)?.superDef;
    if (propName === "constructor" && decl === undefined && base !== undefined && this.classStack[this.classStack.length - 1]?.staticMember !== true) {
      const value = withNodeOrigin(work, id, () => this.ed.convert(resTy, CONV_WIDEN, this.classValueExpr(base)));
      if (rawRecv !== NO_NODE) work.freeNode(rawRecv);
      work.freeNode(id);
      return value;
    }
    if (decl?.kind === DECL_METHOD) {
      const value = withNodeOrigin(work, id, () => this.staticSuperValue(decl, resTy, this.ed.closure(resTy, this.ensureDefRefForDecl(decl), [])));
      if (rawRecv !== NO_NODE) work.freeNode(rawRecv);
      work.freeNode(id);
      return value;
    }
    if (decl !== undefined && decl.kind === DECL_FIELD && (decl.flags & DECL_FLAG_STATIC) !== 0 && (decl.flags & DECL_FLAG_AMBIENT) === 0) {
      // `super.s` in a static member naming an ancestor's static field: that field (a module global), not a call
      const read = withNodeOrigin(work, id, (): ExprId => this.staticSuperValue(decl, resTy, this.ed.globalGet(resTy, this.ensureDefRefForDecl(decl))));
      if (rawRecv !== NO_NODE) work.freeNode(rawRecv);
      work.freeNode(id);
      return read;
    }
    if (decl === undefined && superChainIsClosedInProgram(this.program, enclosing)) {
      // no class on the base prototype chain implements the name (an optional method without a body, `m?(): R;`): the
      // read is undefined, as `super.m?.()` then short-circuits; the receiver is `this`, nothing to evaluate
      const undef = withNodeOrigin(work, id, (): ExprId => {
        const u = this.ed.litUndef(this.typeTable.internUndefined());
        return resTy !== NO_TYPE ? this.ed.convert(resTy, CONV_WIDEN, u) : u;
      });
      if (rawRecv !== NO_NODE) work.freeNode(rawRecv);
      work.freeNode(id);
      return undef;
    }
    const out = withNodeOrigin(work, id, (): ExprId => {
      const recvExpr = this.ensureReceiverExpr(rawRecv, enclosing);
      return this.superMemberCall(resTy, recvExpr, targetId, decl, []);
    });
    work.freeNode(id);
    return out;
  }

  // OrdinarySetWithOwnDescriptor. Both operands have already been evaluated.
  protected receiverStore(recv: ExprId, name: StrId, value: ExprId, viaSuper: boolean): StmtId {
    const target = viaSuper ? this.resolveSuperMemberTarget(this.work.strings.get(name), "setter") : undefined;
    if (target === undefined || target.decl?.kind === DECL_METHOD || target.decl?.kind === DECL_FIELD) {
      const key = this.ed.litStrId(this.typeTable.internString(), name);
      // Static OrdinarySet starts at the receiver, or the lexical base for super.
      // Only a resolved data descriptor reaches this path. Accessors call their setter.
      if (target === undefined || (target.decl!.flags & DECL_FLAG_STATIC) !== 0) {
        const base = viaSuper ? this.program.classes.getClass(this.currentEnclosingClassDef()!)?.superDef : undefined;
        const start = base === undefined ? this.ed.litUndef(this.typeTable.internUndefined()) : this.classValueExpr(base);
        return this.ed.exprStmt(this.lang("staticDataSet", this.typeTable.internVoid(), [recv, key, value, start]));
      }
      return this.ed.exprStmt(this.lang(LANG_SPREAD_SET, this.typeTable.internVoid(), [
        recv, key, value, this.ed.litNum(this.typeTable.internNumber(), -1),
      ]));
    }
    return this.ed.exprStmt(this.superMemberCall(this.typeTable.internVoid(), recv, target.targetId, target.decl, [value]));
  }

  protected lowerReceiverWrite(assignId: NodeId, rawRecv: NodeId, name: StrId, rhsExpr: ExprId, resTy: LocalTypeId, viaSuper: boolean): ExprId {
    const work = this.work;
    const enclosing = this.currentEnclosingClassDef();

    const out = withNodeOrigin(work, assignId, (): ExprId => {
      const recvExpr = this.ensureReceiverExpr(rawRecv, enclosing);
      const valTy = resTy !== NO_TYPE ? resTy : inferExprType(work, rhsExpr);
      const effectiveValTy = valTy !== NO_TYPE ? valTy : this.typeTable.internUnknown();
      const stmts: StmtId[] = [];
      const targetRecv = !viaSuper && isClassQualifier(work, recvExpr) ? recvExpr : this.holdValue(recvExpr, stmts, "superRecv");
      const valTmp = this.work.allocTemp("t5_superVal", this.tempSeq++, effectiveValTy);
      stmts.push(this.ed.letStmt(valTmp.bind, rhsExpr, VAR_CONST));
      stmts.push(this.receiverStore(targetRecv, name, this.readTemp(valTmp), viaSuper));
      return this.ed.blockExpr(effectiveValTy, stmts, this.readTemp(valTmp));
    });
    work.freeNode(assignId);
    return out;
  }

  protected lowerDelete(id: NodeId): ExprId {
    const work = this.work;
    const boolTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : this.typeTable.internBoolean();
    const rawTarget = asExprId(work.slotA(id));
    const tk = work.kindOf(rawTarget);

    const out = withNodeOrigin(work, id, (): ExprId => {
      const strTy = this.typeTable.internString();
      if (tk === HK_ELEM) {
        const elemNode = work.at(rawTarget, HK_ELEM);
        const objExpr = this.visitExpr(readElemObject(work, elemNode));
        const keyExpr = this.ensureStringExpr(this.visitExpr(readElemIndex(work, elemNode)));
        work.freeNode(rawTarget);
        return this.lang(LANG_DELETE_PROPERTY, boolTy, [objExpr, keyExpr]);
      }
      if (tk === HK_PROP) {
        const propNode = work.at(rawTarget, HK_PROP);
        const objExpr = this.visitExpr(readPropObject(work, propNode));
        const keyLit = this.ed.litStrId(strTy, readPropNameId(work, propNode));
        work.freeNode(rawTarget);
        return this.lang(LANG_DELETE_PROPERTY, boolTy, [objExpr, keyLit]);
      }
      return this.lang(LANG_DELETE_PROPERTY, boolTy, [this.visitExpr(rawTarget), this.ed.litStr(strTy, "")]);
    });

    work.freeNode(id);
    return out;
  }

  abstract visitNode(id: NodeId): NodeId;
  protected abstract dispatchCall(callId: NodeId, args: readonly ExprId[]): ExprId;

}
