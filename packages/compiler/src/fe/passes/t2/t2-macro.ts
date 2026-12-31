import { sortUniqueModuleKeys } from "../../../hir/ids.ts";
// @typelith/compiler/fe t2-macro, the typed macro expansion driver (first pass of the single-pass Worker entry):
// 1. O(1) fast path skips modules without macros;
// 2. resolves macro DefKeys exactly through SEC_BINDS -> SEC_IMPORTS / SEC_DECLS + ProgramIndex.importTarget (no name prefix guessing);
// 3. allocates increasing ExpansionIds (1, 2, ...), builds the ExternalTypeResolver (lookupDecl, class / interface member expansion,
//    isSubtypeOf; foreign types imported on demand from the owning module's TIR segment) over the live type table work.types, plus TirMacroContext, and collects sorted deduplicated macroDeps;
// 4. supports a bounded number of rounds of nested macros (default maxDepth = 16, TSS0011 beyond it) and turns MacroContractError into RawDiag.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_BIND,
  NO_EXPANSION,
  asStrId,
  NO_NODE,
  NO_TYPE,
  asBindingId,
  asDefRef,
  asExpansionId,
  type ExpansionId,
  asExprId,
  asNodeId,
  makeDefKey,
  makeModuleKey,
  splitDefKey,
  type DefKey,
  type DefRef,
  type ExprId,
  type LocalTypeId,
  type ModuleKey,
  type NodeId,
} from "../../../hir/ids.ts";
import {
  MACRO_SITE_KINDS,
  MacroContractError,
  createTirMacroCtx,
  type DeclarationIdentity,
  type ExternalTypeResolver,
  type ImportMetaView,
  type MacroDeclView,
  type MacroProject,
  type MacroSiteKind,
  type TirMacroContext,
  type MacroExpansionSession,
} from "../../../hir/macro/macro-api.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readCallRecvMember, readLitNum, readLitStr, readPropNameId, readPropObject } from "../../../hir/tree/ops.ts";
import {
  AOP_ASSIGN,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_OBJ_PROP,
  HK_PROP,
  NK_NONE,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_CALL,
  TK_DECORATOR,
  TK_FN_EXPR,
  TK_FUNC_DECL,
  TK_JSX_ATTR,
  TK_JSX_SPREAD,
  TK_IDENT,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_PAT_ASSIGN,
  TK_TAGGED_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_VAR_STMT,
  type NodeOf,
} from "../../../hir/schema.ts";
import {
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_GETTER,
  DECL_METHOD,
  DECL_SETTER,
  IMP_NAMESPACE,
  defRefIndex,
  isImportDefRef,
  isLocalDefRef,
  type ReadableSeg,
  type WorkSeg,
  DECL_FIELD,
  DECL_IFACE,
  BIND_CLASS,
  BIND_FUNC,
  BIND_IMPORT,
  DECL_GLOBAL,
} from "../../../hir/tree/segment.ts";
import { TY_CLASS, TY_IFACE, TY_OBJECT, type ObjectMember, type TypeTable } from "../../../hir/types/types.ts";
import type { TirVerifyDiag } from "../../../hir/verify/verify.ts";
import { moduleRequests } from "../../assemble/module-order.ts";
import { type ProgramIndex } from "../../assemble/program.ts";
import { LocalProgramTypeContext } from "../../assemble/type-import.ts";
import type { RawDiag } from "../../base.ts";
import { TSS0011 } from "../../diag.ts";
import type { MacroRunner, TypedMacroHandler } from "../../host.ts";

import type { StdBindEnv } from "../t5/t5-stdbind.ts";
import { expandSerde } from "./serde/t2-serde.ts";
import { expandFfi } from "./t2-ffi.ts";
import { expandQuickJS, QUICKJS_MODULE } from "./t2-quickjs.ts";

// ---- 1. Public constants, parameter contracts and the built-in in-memory typed macro runner ----

export const DEFAULT_MAX_MACRO_DEPTH = 16 as const;

export interface T2MacroParams {
  readonly stdBind?: StdBindEnv | undefined;
  readonly work: WorkSeg;
  /** Default: work.types (the live table) */
  readonly typeTable?: TypeTable | undefined;
  readonly program: ProgramIndex;
  readonly macros: MacroRunner<TirMacroContext>;
  readonly macroRegistry?: ReadonlySet<DefKey> | undefined;
  readonly importTriggers?: ReadonlySet<DefKey> | undefined;
  readonly macroOptions?: Readonly<Record<string, unknown>> | ((macroId: DefKey) => unknown) | undefined;
  /** TirMacroContext.packageDir of the macro a trigger belongs to. */
  readonly macroPackageDir?: ((macroId: DefKey) => string | undefined) | undefined;
  /** The project being built (TirMacroContext.project). */
  readonly project?: MacroProject | undefined;
  readonly readImportMeta?: ((index: number) => ImportMetaView | undefined) | undefined;
  readonly maxDepth?: number | undefined;
  readonly file?: string | undefined;
}

export interface T2MacroResult {
  readonly ok: boolean;
  readonly expandedCount: number;
  readonly macroDeps: readonly ModuleKey[];
  /** Errors only (`ok` is false exactly when this is not empty). */
  readonly rawDiagnostics: readonly RawDiag[];
  readonly diagnostics: readonly RawDiag[];
  /** Macro warnings (`ctx.reportWarning`, severity "warning"): never fail the build. */
  readonly warnings: readonly RawDiag[];
}

// ---- 2. Cross-module type queries of macros: the live table work.types + the assembly index ----

function packagePrefixOf(mod: ModuleKey): string {
  const colon = (mod as string).indexOf(":");
  return colon > 0 ? (mod as string).slice(0, colon) : "";
}

/**
 * TypeQueries of macros are answered on the live type table of this segment (LocalProgramTypeContext): declared types and class / interface members of other modules are imported on demand
 * from the target module's TIR segment into this table; other modules touched are recorded in macroDeps.
 */
export class MacroTypeQueries {
  private readonly work: ReadableSeg;
  private readonly program: ProgramIndex;
  private readonly onModule: (mod: ModuleKey) => void;
  private readonly ctxByTable = new Map<TypeTable, LocalProgramTypeContext>();
  private requested: Set<ModuleKey> | undefined;

  constructor(work: ReadableSeg, program: ProgramIndex, onDep: (mod: ModuleKey) => void) {
    this.work = work;
    this.program = program;
    this.onModule = (mod) => {
      if (mod !== work.moduleKey && mod.length > 0) onDep(mod);
    };
  }

  ctxFor(table: TypeTable): LocalProgramTypeContext {
    let ctx = this.ctxByTable.get(table);
    if (ctx === undefined) this.ctxByTable.set(table, (ctx = new LocalProgramTypeContext(this.program, table, this.onModule, this.work)));
    return ctx;
  }

  /** Key written by a macro → canonical key of the class / interface; the result depends on the export table of the written module, so record it too */
  private canonNominal(ctx: LocalProgramTypeContext, defKey: DefKey): DefKey {
    this.onModule(splitDefKey(defKey).moduleKey);
    return ctx.canonNominal(this.program.decls.authoredKey(defKey));
  }

  resolveNominalMembers(
    defKey: DefKey,
    typeArgs: readonly LocalTypeId[],
    dst: TypeTable,
  ): readonly ObjectMember<LocalTypeId>[] | undefined {
    const ctx = this.ctxFor(dst);
    const { decls, classes } = this.program;
    const canonDef = this.canonNominal(ctx, defKey);
    const args = typeArgs.slice();
    // When the caller gave no arguments and the target class / interface has type parameters (lookupDecl looks generic classes up by DefKey), fill in its own parameters to keep the full member view.
    const arity = classes.getTypeParamCount(canonDef);
    if (args.length === 0) for (let i = 0; i < arity; i++) args.push(dst.internTParam(canonDef, i, `T${i}`, NO_TYPE, NO_TYPE));

    let expanded = ctx.expandNominalStructure(canonDef, args);
    if (expanded === undefined) {
      const decl = decls.resolveAndGet(canonDef);
      if (decl !== undefined && decl.localTypeId !== NO_TYPE) {
        const declTy = ctx.importType(decl.moduleKey, decl.localTypeId);
        const declEntry = dst.getType(declTy);
        if (declEntry?.tag === TY_OBJECT) expanded = declTy;
        else if (declEntry?.tag === TY_CLASS || declEntry?.tag === TY_IFACE) expanded = ctx.expandNominalStructure(declEntry.def, declEntry.typeArgs);
      }
    }
    if (expanded === undefined) return undefined;
    const entry = dst.getType(expanded);
    return entry?.tag === TY_OBJECT ? entry.members : undefined;
  }

  resolveExternalDecl(defKey: DefKey, dst: TypeTable): MacroDeclView | undefined {
    const ctx = this.ctxFor(dst);
    const { decls, classes } = this.program;
    const canonDef = this.canonNominal(ctx, defKey);
    const decl = decls.resolveAndGet(canonDef);
    const cls = classes.getClass(canonDef);
    const iface = classes.getIface(canonDef);
    if (decl === undefined && cls === undefined && iface === undefined) return undefined;

    let localTypeId: LocalTypeId = NO_TYPE;
    // Prefer the local type id already bound by SEC_IMPORTS of this segment.
    for (let i = 0; i < this.work.importCount; i++) {
      const imp = this.work.getImport(i);
      if (imp.localTypeId !== NO_TYPE && this.program.importTarget(this.work, i) === canonDef) {
        localTypeId = imp.localTypeId;
        break;
      }
    }
    if (localTypeId === NO_TYPE && decl !== undefined && decl.localTypeId !== NO_TYPE) {
      localTypeId = ctx.importType(decl.moduleKey, decl.localTypeId);
    }
    if (localTypeId === NO_TYPE && cls !== undefined && cls.typeParamCount === 0) {
      localTypeId = dst.internClass(cls.defKey, []);
    } else if (localTypeId === NO_TYPE && iface !== undefined && iface.bodyLocalTypeId !== NO_TYPE && iface.typeParamCount === 0) {
      localTypeId = dst.internIface(iface.defKey, []);
    }

    let members: readonly ObjectMember<LocalTypeId>[] | undefined;
    if (cls !== undefined || iface !== undefined) {
      members = this.resolveNominalMembers(canonDef, [], dst);
    } else if (localTypeId !== NO_TYPE) {
      const te = dst.getType(localTypeId);
      if (te?.tag === TY_OBJECT) members = te.members;
    }

    const head =
      decl !== undefined
        ? { defKey: decl.defKey, moduleKey: decl.moduleKey, declPath: decl.declPath, kind: decl.kind }
        : cls !== undefined
          ? { defKey: cls.defKey, moduleKey: cls.moduleKey, declPath: splitDefKey(cls.defKey).declPath, kind: DECL_CLASS }
          : { defKey: iface!.defKey, moduleKey: iface!.moduleKey, declPath: splitDefKey(iface!.defKey).declPath, kind: DECL_IFACE };
    this.onModule(head.moduleKey);
    return { ...head, localTypeId, ...(members !== undefined ? { members } : {}) };
  }

  /** Whether the source evaluates `target` before this module. What a macro adds does not change the evaluation order. */
  private canImportModule(target: ModuleKey): boolean {
    if (this.requested === undefined) {
      this.requested = new Set<ModuleKey>();
      const stack = [this.work.moduleKey];
      while (stack.length > 0) {
        const seg = this.program.segments.get(stack.pop()!);
        if (seg === undefined) continue;
        for (const next of moduleRequests(seg)) {
          if (this.requested.has(next)) continue;
          this.requested.add(next);
          stack.push(next);
        }
      }
    }
    return target !== this.work.moduleKey && this.requested.has(target);
  }

  asExternalResolver(table: TypeTable): ExternalTypeResolver {
    return {
      typeCtx: this.ctxFor(table),
      resolveExternalDecl: (defKey: DefKey, tbl: TypeTable) => this.resolveExternalDecl(defKey, tbl),
      resolveNominalMembers: (defKey: DefKey, typeArgs: readonly LocalTypeId[], tbl: TypeTable) =>
        this.resolveNominalMembers(defKey, typeArgs, tbl),
      onMacroDep: (mod: ModuleKey) => this.onModule(mod),
      canImportModule: (mod: ModuleKey) => this.canImportModule(mod),
      canonicalDefKey: (defKey: DefKey) => canonicalMacroKey(this.program, this.work, defKey),
      importTarget: (index: number) => this.program.importTarget(this.work, index),
      importNames: (index: number, defKey: DefKey) => this.program.importTarget(this.work, index) === this.program.decls.authoredKey(defKey),
    };
  }
}

// ---- 3. Structured DefKey resolution of macro trigger points (SEC_BINDS -> SEC_IMPORTS / SEC_DECLS, no name guessing) ----

/** Key asked for by the macro API and built-in specialization: a declaration key for this module; for others the public name written in the import record or namespace member. */
function canonicalMacroKey(program: ProgramIndex, work: ReadableSeg, key: DefKey): DefKey {
  return splitDefKey(key).moduleKey === work.moduleKey ? program.decls.canonicalDefKey(key) : program.decls.publicKey(key);
}

interface ResolvedCalleeDef {
  readonly rawDefKey: DefKey;
  readonly canonicalDefKey: DefKey;
}

interface PendingMacroSite {
  readonly declaration: DeclarationIdentity | undefined;
  readonly site: NodeOf<MacroSiteKind>;
  readonly rawDefKey: DefKey;
  readonly canonicalDefKey: DefKey;
}

function isMacroSiteKind(kind: number): kind is MacroSiteKind {
  for (let i = 0; i < MACRO_SITE_KINDS.length; i++) {
    if (MACRO_SITE_KINDS[i] === kind) return true;
  }
  return false;
}

function resolveDefRefTarget(
  work: WorkSeg,
  program: ProgramIndex,
  ref: DefRef,
): ResolvedCalleeDef | undefined {
  if ((ref as number) <= 0) return undefined;
  const idx = defRefIndex(ref);
  if (isImportDefRef(ref)) {
    if (idx < 0 || idx >= work.importCount) return undefined;
    const imp = work.getImport(idx);
    const rawDefKey = imp.defKey;
    return {
      rawDefKey,
      canonicalDefKey: program.importTarget(work, idx),
    };
  }
  if (isLocalDefRef(ref)) {
    if (idx < 0 || idx >= work.declCount) return undefined;
    const decl = work.getDecl(idx);
    const rawDefKey = makeDefKey(work.moduleKey, decl.declPath);
    return {
      rawDefKey,
      canonicalDefKey: program.decls.canonicalDefKey(rawDefKey),
    };
  }
  return undefined;
}

export function resolveExprTargetDef(
  work: WorkSeg,
  program: ProgramIndex,
  rawExpr: ExprId,
): ResolvedCalleeDef | undefined {
  let expr = rawExpr;
  while (expr !== NO_NODE && work.is(expr, TK_TYPE_ASSERT)) {
    expr = asExprId(work.slotA(expr));
  }
  if (expr === NO_NODE) return undefined;

  // Path A: plain identifier -> TK_IDENT.slotA (SEC_BINDS) -> ownerOrDef (SEC_IMPORTS / SEC_DECLS)
  if (work.is(expr, TK_IDENT)) {
    const bindId = asBindingId(work.slotA(expr));
    const bIdx = bindId as number;
    if (bindId === NO_BIND || bIdx < 1 || bIdx > work.bindCount) return undefined;
    const bind = work.getBind(bindId);
    if (bind.ownerOrDef <= 0) return undefined;
    const kind = bind.kindAndFlags & 0xff, ref = asDefRef(bind.ownerOrDef);
    // a local or a parameter is owned by its function: that function is not what the identifier names
    if (kind !== BIND_FUNC && kind !== BIND_CLASS && kind !== BIND_IMPORT && !(isLocalDefRef(ref) && work.getDecl(defRefIndex(ref)).kind === DECL_GLOBAL)) return undefined;
    return resolveDefRefTarget(work, program, ref);
  }

  // Path B: namespace import member -> HK_PROP(TK_IDENT -> SEC_IMPORTS[IMP_NAMESPACE], propStr)
  if (work.is(expr, HK_PROP)) {
    const objId = readPropObject(work, expr);
    if (!work.is(objId, TK_IDENT)) return undefined;
    const bindId = asBindingId(work.slotA(objId));
    const bIdx = bindId as number;
    if (bindId === NO_BIND || bIdx < 1 || bIdx > work.bindCount) return undefined;
    const bind = work.getBind(bindId);
    if (bind.ownerOrDef <= 0) return undefined;

    const ref = asDefRef(bind.ownerOrDef);
    if (!isImportDefRef(ref)) return undefined;
    const idx = defRefIndex(ref);
    if (idx < 0 || idx >= work.importCount) return undefined;
    const imp = work.getImport(idx);
    if (imp.kind !== IMP_NAMESPACE) return undefined;

    const propName = work.strings.get(readPropNameId(work, expr));
    if (propName.length === 0) return undefined;
    const rawDefKey = makeDefKey(imp.moduleKey, propName);
    return {
      rawDefKey,
      canonicalDefKey: program.decls.publicKey(rawDefKey),
    };
  }

  return undefined;
}

function resolveSiteTrigger(
  work: WorkSeg,
  program: ProgramIndex,
  id: NodeId,
  isRegisteredMacro: (resolved: ResolvedCalleeDef) => boolean,
): { readonly resolved: ResolvedCalleeDef; readonly stopDescent: boolean } | undefined {
  const kind = work.kindOf(id);
  if (kind === TK_CALL || kind === TK_TAGGED_TEMPLATE) {
    const resolved = resolveExprTargetDef(work, program, asExprId(work.slotA(id)));
    if (resolved !== undefined && isRegisteredMacro(resolved)) {
      return { resolved, stopDescent: kind === TK_TAGGED_TEMPLATE };
    }
    return undefined;
  }
  if (kind === TK_JSX_ELEM) {
    const tagResolved = resolveExprTargetDef(work, program, asExprId(work.slotA(id)));
    if (tagResolved !== undefined && isRegisteredMacro(tagResolved)) {
      return { resolved: tagResolved, stopDescent: true };
    }
    const factoryResolved = resolveDefRefTarget(work, program, asDefRef(readCallRecvMember(work, id)));
    if (factoryResolved !== undefined && isRegisteredMacro(factoryResolved)) {
      return { resolved: factoryResolved, stopDescent: false };
    }
    return undefined;
  }
  if (kind === TK_JSX_FRAG) {
    const factoryResolved = resolveDefRefTarget(work, program, asDefRef(work.slotA(id)));
    if (factoryResolved !== undefined && isRegisteredMacro(factoryResolved)) {
      return { resolved: factoryResolved, stopDescent: false };
    }
    return undefined;
  }
  if (kind === TK_DECORATOR) {
    let decExpr = asExprId(work.slotA(id));
    while (decExpr !== NO_NODE && work.is(decExpr, TK_TYPE_ASSERT)) {
      decExpr = asExprId(work.slotA(decExpr));
    }
    if (decExpr !== NO_NODE && work.is(decExpr, TK_CALL)) {
      decExpr = asExprId(work.slotA(decExpr));
    }
    const resolved = resolveExprTargetDef(work, program, decExpr);
    if (resolved !== undefined && isRegisteredMacro(resolved)) {
      return { resolved, stopDescent: false };
    }
    return undefined;
  }
  return undefined;
}

// Only explicit keys participate in identity. A dynamic key is evaluated once
// by the runtime factory, never by the compiler. Literal keys also scope nested sites.
function jsxKey(work: WorkSeg, site: NodeId): string | undefined {
  // JSX precedence: the last same-name attribute wins, and a spread after it may override it.
  let key: string | undefined;
  for (let i = 0; i < readCallArgCount(work, site); i++) {
    const attr = readCallArgAt(work, site, i);
    if (work.is(attr, TK_JSX_SPREAD)) {
      if (key !== undefined) key = "dynamic";
      continue;
    }
    if (!work.is(attr, TK_JSX_ATTR)) break;
    if (work.strings.get(asStrId(work.slotB(attr))) !== "key") continue;
    const value = asExprId(work.slotA(attr));
    if (work.is(value, HK_LIT_STR)) key = "s" + readLitStr(work, value);
    else if (work.is(value, HK_LIT_NUM)) key = "n" + readLitNum(work, value);
    else key = "dynamic";
  }
  return key;
}

function collectPendingMacroSites(
  work: WorkSeg,
  program: ProgramIndex,
  isRegisteredMacro: (resolved: ResolvedCalleeDef) => boolean,
  haltedSites: ReadonlyMap<NodeId, ExpansionId>,
  dev: boolean,
  /** Dev identities of the source's own sites, taken in the tree as written: a site inside a container macro is collected only later. */
  identities: Map<string, DeclarationIdentity>,
): PendingMacroSite[] {
  const visited = new Uint8Array(work.nodeCount);
  const out: PendingMacroSite[] = [];
  const seen = dev ? new Map<string, DeclarationIdentity>() : undefined;
  const segment = (parent: string, name: string): string => parent + name.length + ":" + name;
  /** While a container is walked for identities alone: the nodes to hand back to the traversal that collects. */
  let walked: number[] | undefined;


  // Post-order collection (macro calls in inner arguments expand before outer ones; rewriteNode in place keeps parent argument slot NodeIds valid);
  // syntax container macros (the <Trans> tag macro, the t`...` template tag macro) expand before their children so they read unrewritten child JSX / argument macros.
  const visit = (id: NodeId, name = "", parent = "", hint = "", inFunction = false): void => {
    const idx = id as number;
    if (idx <= 0 || idx >= work.nodeCount || visited[idx] !== 0) return;
    visited[idx] = 1;
    walked?.push(idx);
    const kind = work.kindOf(id);
    if (kind === NK_NONE) return;

    const trigger = isMacroSiteKind(kind) && haltedSites.get(id) !== work.expansionOf(id)
      ? resolveSiteTrigger(work, program, id, isRegisteredMacro)
      : undefined;
    // A moved node keeps its slots, also where it takes the place of the container; its tag or callee is then still the source's.
    const own = work.expansionOf(id) === NO_EXPANSION, head = asNodeId(work.slotA(id));
    const written = trigger && (own || (kind !== TK_JSX_FRAG && work.expansionOf(head) === NO_EXPANSION))
      ? `${kind}:${kind === TK_JSX_FRAG ? work.posOf(id) : work.posOf(head)}:${head}:${work.slotB(id)}`
      : undefined;
    let declaration = written === undefined ? undefined : identities.get(written);
    if (seen && trigger && own && written !== undefined && declaration === undefined) {
      const target = kind === TK_JSX_ELEM
        ? resolveExprTargetDef(work, program, asExprId(work.slotA(id)))?.canonicalDefKey
        : trigger.resolved.canonicalDefKey;
      const jsx = kind === TK_JSX_ELEM || kind === TK_JSX_FRAG;
      const instance = kind === TK_JSX_ELEM ? jsxKey(work, id) : undefined;
      const tag = kind === TK_JSX_ELEM ? asExprId(work.slotA(id)) : NO_NODE;
      const label = name || hint || target || (work.is(tag, HK_LIT_STR) ? readLitStr(work, tag) : "");
      const scope = segment(segment(parent, label), target ?? "");
      const key = jsx ? segment(scope, instance === undefined ? "tag" : "key") : scope;
      const previous = seen.get(key);
      if (!jsx && previous) previous.ambiguous = true;
      const ordinal = previous && instance === undefined ? previous.ordinal + 1 : 0;
      declaration = {
        moduleKey: work.moduleKey, parent, inFunction, name: label, target, ordinal,
        ambiguous: !label || !target || (!jsx && !!previous),
        typeKey: work.types.canonKeyOf(work.typeOf(id)),
      };
      if (jsx) {
        declaration = { ...declaration, jsxKeyed: instance !== undefined };
        parent = segment(key, instance ?? String(ordinal));
      }
      seen.set(key, declaration);
      identities.set(written, declaration);
    }
    if (trigger !== undefined && trigger.stopDescent) {
      if (seen && !walked) {
        walked = [];
        const kept = out.length;
        forEachChild(work, id, child => visit(child, "", parent, "", inFunction));
        out.length = kept;
        for (const node of walked) visited[node] = 0;
        walked = undefined;
      }
      out.push({
        declaration,
        site: id as NodeOf<MacroSiteKind>,
        rawDefKey: trigger.resolved.rawDefKey,
        canonicalDefKey: trigger.resolved.canonicalDefKey,
      });
      return;
    }

    if ((kind === TK_ARROW_FN || kind === TK_FN_EXPR) && name && work.expansionOf(id) !== NO_EXPANSION && work.slotA(id) === 0) {
      const ref = work.addDecl(`$macro.${id}`, name, DECL_FUNC, work.typeOf(id));
      work.setSlotA(id, ref);
    }
    let namedChild: number = NO_NODE;
    let childName = "";
    if (kind === TK_TYPE_ASSERT || kind === HK_OBJ_PROP) {
      namedChild = work.slotA(id);
      childName = kind === TK_TYPE_ASSERT ? name : work.strings.get(asStrId(work.slotB(id)));
    } else if (kind === TK_VAR_STMT || kind === TK_PAT_ASSIGN || (kind === TK_ASSIGN && work.flagsOf(id) === AOP_ASSIGN)) {
      const lhs = work.slotA(id) as NodeId;
      if (work.is(lhs, TK_IDENT)) {
        namedChild = work.slotB(id);
        childName = work.getBind(asBindingId(work.slotA(lhs))).name;
      }
    }
    if (dev && (kind === TK_FUNC_DECL || kind === TK_ARROW_FN || kind === TK_FN_EXPR)) {
      const ref = asDefRef(work.slotA(id));
      const decl = isLocalDefRef(ref) ? work.getDecl(defRefIndex(ref)) : undefined;
      inFunction = true;
      parent = segment(parent, name || hint || decl?.name || "");
    }
    const childHint = dev && kind === TK_JSX_ATTR ? work.strings.get(asStrId(work.slotB(id))) : "";
    forEachChild(work, id, child => visit(child, child === namedChild ? childName : "", parent, childHint, inFunction));

    if (trigger !== undefined) {
      out.push({
        declaration,
        site: id as NodeOf<MacroSiteKind>,
        rawDefKey: trigger.resolved.rawDefKey,
        canonicalDefKey: trigger.resolved.canonicalDefKey,
      });
    }
  };

  const rCount = work.rootCount();
  for (let i = 0; i < rCount; i++) {
    const rootId = work.rootAt(i);
    if (rootId !== NO_NODE) visit(rootId);
  }

  const dCount = work.declCount;
  for (let i = 0; i < dCount; i++) {
    const { bodyNode, kind, name, declPath } = work.getDecl(i);
    if (bodyNode === NO_NODE) continue;
    const callable = kind === DECL_FUNC || kind === DECL_METHOD || kind === DECL_CTOR || kind === DECL_GETTER || kind === DECL_SETTER;
    visit(bodyNode, kind === DECL_FIELD ? name : "", dev ? declPath : "", "", callable);
  }

  return out;
}

function toRawDiag(
  file: string,
  fallbackNode: NodeId,
  work: WorkSeg,
  diag: TirVerifyDiag,
): RawDiag {
  const rawPos = diag.pos > 0 ? diag.pos : work.posOf(fallbackNode);
  const utf8Pos = rawPos >= 0 ? rawPos : 0;
  return {
    code: diag.code,
    message: diag.message,
    file,
    utf8Pos,
    utf8End: utf8Pos,
    ...(diag.severity !== undefined ? { severity: diag.severity } : {}),
  };
}

// ---- 4. Main entry of t2-macro: runT2Macro ----

interface NormalizedTriggerIndex {
  readonly keys: ReadonlySet<DefKey>;
  readonly modules: ReadonlySet<ModuleKey>;
  readonly packages: ReadonlySet<string>;
}

const triggerIndexCache = new WeakMap<ProgramIndex["decls"], WeakMap<ReadonlySet<DefKey>, NormalizedTriggerIndex>>(); // detour-ok: cache canonicalized macro/import trigger sets per program decl table

const SERDE_API_MOD = makeModuleKey("std", "src/lith/serde-api.ts");
const SERDE_SURFACE_MOD = makeModuleKey("lith", "serde");
const FFI_SURFACE_MOD = makeModuleKey("lith", "ffi");
const EMPTY_MACRO_DEPS: readonly ModuleKey[] = [];
const EMPTY_RAW_DIAGS: readonly RawDiag[] = [];

function getTriggerIndex(
  decls: ProgramIndex["decls"],
  rawSet: ReadonlySet<DefKey> | undefined,
): NormalizedTriggerIndex | undefined {
  if (rawSet === undefined || rawSet.size === 0) return undefined;
  let bySet = triggerIndexCache.get(decls);
  if (bySet === undefined) {
    bySet = new WeakMap<ReadonlySet<DefKey>, NormalizedTriggerIndex>(); // detour-ok: inner WeakMap keyed by caller trigger Set
    triggerIndexCache.set(decls, bySet);
  }
  let idx = bySet.get(rawSet);
  if (idx !== undefined) return idx;
  const keys = new Set<DefKey>(); // detour-ok: canonicalized trigger DefKeys
  const modules = new Set<ModuleKey>(); // detour-ok: modules owning trigger DefKeys
  const packages = new Set<string>(); // detour-ok: package prefixes owning trigger DefKeys
  for (const key of rawSet) {
    const canon = decls.publicKey(key);
    keys.add(canon);
    const modA = splitDefKey(key).moduleKey;
    const modB = splitDefKey(canon).moduleKey;
    modules.add(modA);
    modules.add(modB);
    const pkgA = packagePrefixOf(modA);
    if (pkgA !== "") packages.add(pkgA);
    const pkgB = packagePrefixOf(modB);
    if (pkgB !== "") packages.add(pkgB);
  }
  idx = { keys, modules, packages };
  bySet.set(rawSet, idx);
  return idx;
}

/** Whether an import of the module, a member of a namespace it imports, or a declaration of its own is a trigger. */
function moduleMayReferenceTriggers(
  work: ReadableSeg,
  program: ProgramIndex,
  regIdx: NormalizedTriggerIndex | undefined,
  impIdx: NormalizedTriggerIndex | undefined,
): boolean {
  if (work.hasMacroCalls) return true;
  if (regIdx === undefined && impIdx === undefined) return false;
  const { decls } = program;
  for (let i = 0; i < work.importCount; i++) {
    const imp = work.getImport(i);
    const canon = program.importTarget(work, i);
    if (impIdx?.keys.has(canon) === true) return true;
    if (regIdx !== undefined) {
      if (regIdx.keys.has(canon)) return true;
      if (imp.kind === IMP_NAMESPACE) {
        const pkg = packagePrefixOf(imp.moduleKey);
        if (regIdx.modules.has(imp.moduleKey) || (pkg !== "" && regIdx.packages.has(pkg))) return true;
        for (const expName of decls.moduleExportNames(imp.moduleKey)) {
          const targetId = decls.resolveExport(imp.moduleKey, expName);
          const d = targetId !== undefined ? decls.getDecl(targetId) : undefined;
          if (d !== undefined && regIdx.keys.has(d.defKey)) return true;
        }
      }
    }
  }
  if (regIdx !== undefined && regIdx.modules.has(work.moduleKey)) {
    for (let d = 0; d < work.declCount; d++) {
      if (regIdx.keys.has(decls.canonicalDefKey(makeDefKey(work.moduleKey, work.getDecl(d).declPath)))) return true;
    }
  }
  return false;
}

/** Whether t2 may find a macro site in the module: what the driver asks before it sends a module to a MacroWorker. */
export function mayHoldMacroSites(seg: ReadableSeg, registry: ReadonlySet<DefKey>, program: ProgramIndex): boolean {
  return moduleMayReferenceTriggers(seg, program, getTriggerIndex(program.decls, registry), undefined);
}

function builtinSpecializers(work: WorkSeg, program: ProgramIndex, stdBind: StdBindEnv | undefined) {
  const { decls } = program;
  let serde = false, ffi = false, quickjs = false;
  const include = (owner: ModuleKey) => {
    if (owner === FFI_SURFACE_MOD) ffi = true;
    if (owner === QUICKJS_MODULE) quickjs = true;
    if (stdBind && (owner === SERDE_SURFACE_MOD || owner === SERDE_API_MOD)) serde = true;
  };
  for (let i = 0; i < work.importCount && !(serde && ffi && quickjs); i++) {
    const imp = work.getImport(i);
    if (imp.declPath === "JSON" && stdBind?.libModules.has(imp.moduleKey)) serde = true;
    include(imp.moduleKey);
    include(splitDefKey(program.importTarget(work, i)).moduleKey);
    if (imp.kind === IMP_NAMESPACE) {
      // A barrel's namespace has no single canonical owner. Use the same
      // member keys as resolveExprTargetDef.
      for (const name of decls.moduleExportNames(imp.moduleKey)) {
        include(splitDefKey(decls.publicKey(makeDefKey(imp.moduleKey, name))).moduleKey);
      }
    }
  }
  return { serde, ffi, quickjs };
}

export function runT2Macro(params: T2MacroParams): T2MacroResult {
  const { work, program, macros, macroRegistry } = params;
  const typeTable = params.typeTable ?? work.types;
  work.types = typeTable;
  const regIdx = getTriggerIndex(program.decls, macroRegistry);
  const impIdx = getTriggerIndex(program.decls, params.importTriggers);
  const hasUserMacros = moduleMayReferenceTriggers(work, program, regIdx, impIdx);
  const initial = hasUserMacros ? undefined : builtinSpecializers(work, program, params.stdBind);
  if (initial && !initial.serde && !initial.ffi && !initial.quickjs) {
    return {
      ok: true,
      expandedCount: 0,
      macroDeps: EMPTY_MACRO_DEPS,
      rawDiagnostics: EMPTY_RAW_DIAGS,
      diagnostics: EMPTY_RAW_DIAGS,
      warnings: EMPTY_RAW_DIAGS,
    };
  }

  const collectedMacroDeps = new Set<ModuleKey>(); // detour-ok: collect unique cross-module macro dependencies
  const rawDiagnostics: RawDiag[] = [];
  const typeQueries = new MacroTypeQueries(work, program, (depMod) => collectedMacroDeps.add(depMod));
  const externalResolver = typeQueries.asExternalResolver(typeTable);
  const file = params.file ?? (work.moduleKey as string);
  let expandedCount = 0;

  const maxDepth = params.maxDepth ?? DEFAULT_MAX_MACRO_DEPTH;

  // 2. Normalize the explicit macro registry and collect macro handlers through the single MacroRunner.expandTypedMacros contract.
  // Re-exports have one handler identity: getTriggerIndex already holds every canonical key (raw spelling kept for options).
  const normalizedRegistry = new Set<DefKey>(regIdx?.keys); // detour-ok: session macro trigger lookup including dynamic session handlers

  const sessionHandlers = new Map<DefKey, TypedMacroHandler<TirMacroContext>>(); // detour-ok: session macro DefKey -> handler table
  if (hasUserMacros) macros.expandTypedMacros(work.moduleKey, (macroId: DefKey, handler: TypedMacroHandler<TirMacroContext>): void => {
    const canon = program.decls.publicKey(macroId);
    sessionHandlers.set(canon, handler);
    normalizedRegistry.add(canon);
  });

  const isRegisteredMacro = (resolved: ResolvedCalleeDef): boolean =>
    normalizedRegistry.has(resolved.canonicalDefKey);

  const dispatchMacroHandler = (
    canonId: DefKey,
    session: MacroExpansionSession,
  ): boolean => {
    const handler = sessionHandlers.get(canonId);
    if (handler === undefined) return false;
    handler(session);
    return true;
  };

  // 3. Build the cross-module type queries over this segment's table, run import triggers, then expand all macros and nested sites for a bounded number of rounds (maxDepth).
  const resolveOptions = (canonId: DefKey, rawId: DefKey): unknown => {
    const opt = params.macroOptions;
    if (opt === undefined) return undefined;
    if (typeof opt === "function") return opt(canonId);
    if (Object.hasOwn(opt, canonId)) return opt[canonId];
    if (Object.hasOwn(opt, rawId)) return opt[rawId];
    const pkg = packagePrefixOf(splitDefKey(canonId).moduleKey);
    if (pkg !== "" && Object.hasOwn(opt, pkg)) return opt[pkg];
    return undefined;
  };

  const normalizedImportTriggers = impIdx?.keys;

  // Finished sites, with the expansion their node came from: a later macro may put a new call in the same node.
  const haltedSites = new Map<NodeId, ExpansionId>(); // detour-ok: fixed-point guard for non-rewritten macro call sites
  let nextExpansionNum = 1;

  /** Runs one trigger's handler: its options, diagnostics and macro deps. `executed` is false without a handler or when it threw. */
  const runSession = (
    { canonicalDefKey, rawDefKey }: ResolvedCalleeDef,
    at: { readonly site: NodeId; readonly importIndex?: number; readonly declaration?: DeclarationIdentity | undefined },
  ) => {
    const { site } = at;
    const expansionId = asExpansionId(nextExpansionNum++);
    const session = createTirMacroCtx({
      work,
      ...at,
      site: site as NodeOf<MacroSiteKind>,
      options: resolveOptions(canonicalDefKey, rawDefKey),
      packageDir: params.macroPackageDir?.(canonicalDefKey),
      project: params.project,
      filePath: file,
      readImportMeta: params.readImportMeta,
      expansionId,
      typeTable,
      resolver: externalResolver,
    });
    const diags = new Set<TirVerifyDiag>(); // detour-ok: one session's diagnostics, each reported once
    let executed = false;
    try {
      executed = dispatchMacroHandler(canonicalDefKey, session);
    } catch (err: unknown) {
      if (err instanceof MacroContractError) {
        for (const d of session.diagnostics) diags.add(d);
        diags.add(err.diag);
      } else {
        const utf8Pos = Math.max(work.posOf(site), 0);
        const msg = err instanceof Error ? err.message : String(err);
        rawDiagnostics.push({ code: TSS0011, message: `Typed macro "${canonicalDefKey}" threw an error: ${msg}`, file, utf8Pos, utf8End: utf8Pos });
      }
    }
    for (const d of session.diagnostics) diags.add(d);
    for (const d of diags) rawDiagnostics.push(toRawDiag(file, site, work, d));
    for (const dep of session.getMacroDeps()) if (dep !== work.moduleKey) collectedMacroDeps.add(dep);
    return { session, expansionId, executed };
  };

  if (hasUserMacros && normalizedImportTriggers !== undefined && normalizedImportTriggers.size > 0) {
    const initialImportCount = work.importCount;
    for (let importIndex = 0; importIndex < initialImportCount; importIndex++) {
      const canonicalDefKey = program.importTarget(work, importIndex);
      if (!normalizedImportTriggers.has(canonicalDefKey)) continue;
      const rawDefKey = work.getImport(importIndex).defKey;
      if (runSession({ rawDefKey, canonicalDefKey }, { site: NO_NODE, importIndex }).executed) expandedCount++;
    }
  }

  let depth = 0;
  const identities = new Map<string, DeclarationIdentity>();
  for (let round = 0; hasUserMacros; round++) {
    const pending = collectPendingMacroSites(work, program, isRegisteredMacro, haltedSites, params.project?.dev === true && round === 0, identities);
    if (pending.length === 0) {
      break;
    }

    if (depth >= maxDepth) {
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i]!;
        const pos = work.posOf(item.site);
        const utf8Pos = pos >= 0 ? pos : 0;
        rawDiagnostics.push({
          code: TSS0011,
          message: `Typed macro "${item.canonicalDefKey}" exceeded maximum expansion depth (${maxDepth})`,
          file,
          utf8Pos,
          utf8End: utf8Pos,
        });
      }
      break;
    }

    let madeProgressInRound = false;
    let openedContainer = false;

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]!;
      const site = item.site;
      const origKind = work.kindOf(site);

      // Skip a candidate that an earlier inner expansion rewrote or released.
      if (!isMacroSiteKind(origKind)) {
        continue;
      }
      const recheck = resolveSiteTrigger(work, program, site, isRegisteredMacro);
      if (recheck === undefined) {
        continue;
      }
      const origSlotA = work.slotA(site);
      const origSlotB = work.slotB(site);

      const { session, expansionId, executed } = runSession(recheck.resolved, { site, declaration: item.declaration });
      const siteRewrittenInThisStep = work.expansionOf(site) === expansionId;
      const stillSameNode =
        work.kindOf(site) === origKind &&
        work.slotA(site) === origSlotA &&
        work.slotB(site) === origSlotB;
      const jsxLoweredToFactoryCall =
        (origKind === TK_JSX_ELEM || origKind === TK_JSX_FRAG) &&
        work.is(site, TK_CALL) &&
        resolveExprTargetDef(work, program, asExprId(work.slotA(site)))?.canonicalDefKey === recheck.resolved.canonicalDefKey;

      if (stillSameNode || jsxLoweredToFactoryCall || (isMacroSiteKind(work.kindOf(site)) && !siteRewrittenInThisStep)) {
        // Halt nodes left unrewritten, kept in shape (such as cls(...)) or lowered to factory calls, so the next round does not trigger them forever.
        haltedSites.set(site, work.expansionOf(site));
        // Its children were not collected while it waited for its own macro.
        if (recheck.stopDescent) openedContainer = true;
      }

      if (executed && (siteRewrittenInThisStep || work.kindOf(site) !== origKind || session.diagnostics.every((d) => d.severity === "warning"))) {
        // The macro rewrote enclosing statements with replaceNode/replaceSliceNodes without touching the site itself: they may introduce new macro sites.
        expandedCount++;
        if (session.hasEdited()) madeProgressInRound = true;
      }
    }

    if (madeProgressInRound) depth++;
    else if (!openedContainer) break;
  }

  // Macro expansion can introduce imports. Screen the resulting set once.
  const builtins = initial ?? builtinSpecializers(work, program, params.stdBind);
  if (builtins.serde && params.stdBind !== undefined) {
    expandedCount += expandSerde(work, program, params.stdBind, typeQueries.ctxFor(typeTable), externalResolver, rawDiagnostics, file,
      node => resolveExprTargetDef(work, program, asExprId(node))?.canonicalDefKey);
  }
  // lith:ffi's static C calls: after user macros, like serde.
  if (builtins.ffi) expandedCount += expandFfi(work, typeQueries.ctxFor(typeTable), externalResolver, rawDiagnostics, file,
    (key) => canonicalMacroKey(program, work, key), (node) => resolveExprTargetDef(work, program, asExprId(node))?.canonicalDefKey);

  if (builtins.quickjs) expandedCount += expandQuickJS(work, typeQueries.ctxFor(typeTable), externalResolver, rawDiagnostics, file,
    (key) => canonicalMacroKey(program, work, key));

  const macroDeps = sortUniqueModuleKeys(collectedMacroDeps, work.moduleKey);
  const errors = rawDiagnostics.filter((d) => d.severity !== "warning");
  const warnings = rawDiagnostics.filter((d) => d.severity === "warning");
  return {
    ok: errors.length === 0,
    expandedCount,
    macroDeps,
    rawDiagnostics: errors,
    diagnostics: errors,
    warnings,
  };
}
