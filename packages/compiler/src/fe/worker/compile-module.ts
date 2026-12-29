// @typelith/compiler/fe the single-module single-pass Worker pure function entry compileModuleTirToHir:
// runs strictly in order on one mutable WorkSeg.fromTir(tirSeg) (the sealed tirSeg stays read-only):
//   1. t2-macro      (runT2Macro: O(1) fast path for modules without macros; failures return user diagnostics at original source positions)
//   2. tv-verify-tir (verifyTirSeg: only after macro expansion, checks only macro-made nodes and types interned after the macros; --verify-full checks everything and collects
//                    subtypeDivergences of original nodes without blocking the build)
//   3. t3-normalize  (runT3Normalize)
//   4. t4-desugar    (runT4Desugar: t4-patterns / t4-ops-chain / t4-loops)
//   5. t5-bind       (runT5Bind)
//   6. t6-closures   (runT6Classes + runT6Closures)
//   7. compactWorkSeg(work, "hir") + verifyHirSeg(hirSeg), the final gate (a violation throws an internal compiler contract error, ICE, with the moduleKey)
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { isSharedBuffer } from "../../hir/ids.ts";
import type {
  AlignedBuffer8,
  DefKey,
  DefRef,
  LocalTypeId,
  ModuleKey,
} from "../../hir/ids.ts";
import { NO_TYPE, splitDefKey } from "../../hir/ids.ts";
import type { ImportMetaView } from "../../hir/macro/macro-api.ts";
import { IMP_CLASS, IMP_FUNC, IMP_NAMESPACE, IMP_TYPE, TreeSeg, WorkSeg, makeLocalDefRef } from "../../hir/tree/segment.ts";
import type { TypeTable } from "../../hir/types/types.ts";
import {
  verifyHirSeg,
  verifyTirSeg,
  type HirVerifyDiag,
  type SubtypeDivergence,
} from "../../hir/verify/verify.ts";
import { compactWorkSeg, decodeTreeSeg } from "../../hir/wire/wire.ts";
import { ProgramIndex } from "../assemble/program.ts";
import { ForeignTypeImporter, LocalProgramTypeContext } from "../assemble/type-import.ts";
import type { FrontendDiag, RawDiag } from "../base.ts";
import { verifyDiagsToRaw, computeLineStartsUtf8, resolveRawDiag, sortDiagnostics } from "../diag.ts";
import { NoopMacroRunner, type MacroRunner, type WorkerModulePayload } from "../host.ts";
import type { MacroInput } from "../macro-input.ts";
import { runT2Macro } from "../passes/t2/t2-macro.ts";
import { runT3Normalize } from "../passes/t3-normalize.ts";
import { runT4Desugar, type T4DesugarHelpers } from "../passes/t4/t4-loops.ts";
import { OBJECT_REST_LANG, SUPPRESSED_ERROR_LIB_KEY, type StdBindTarget } from "../assemble/stdlib.ts";
import { runT5Bind, type T5BindOptions } from "../passes/t5/t5-calls.ts";
import type { LangItemLookup, LangItemRef } from "../passes/t5/t5-lang.ts";
import type { StdBindEnv } from "../passes/t5/t5-stdbind.ts";
import { runT6Classes } from "../passes/t6/t6-classes.ts";
import { runT6Closures } from "../passes/t6/t6-closures.ts";

// ---- 1. Public internal contract violation error (ICE) and input / output contracts ----

export class HirContractIceError extends Error {
  readonly moduleKey: ModuleKey;
  readonly hirDiagnostics: readonly HirVerifyDiag[];

  constructor(moduleKey: ModuleKey, hirDiagnostics: readonly HirVerifyDiag[]) {
    const first = hirDiagnostics[0];
    const detail =
      first !== undefined
        ? `${first.code} at node #${first.nodeId} (origin #${first.origin}, pos ${first.pos}): ${first.message}`
        : "unknown HIR contract violation";
    super(
      `[ICE] HIR exit verification failed for module "${moduleKey}" (${hirDiagnostics.length} violation(s)): ${detail}`,
    );
    this.name = "HirContractIceError";
    this.moduleKey = moduleKey;
    this.hirDiagnostics = hirDiagnostics;
  }
}

export type PlatformConstValue = boolean | number | string;

interface ExpansionInput {
  readonly startStage?: "T3" | undefined;
  readonly expandedWork?: WorkSeg | undefined;
}

export interface ModuleCompileInput extends ExpansionInput {
  readonly moduleKey?: ModuleKey | undefined;
  /** In-process compilation consumes decoded segments and the assembled index. */
  readonly tirSeg: TreeSeg;
  readonly program: ProgramIndex;
  readonly macros?: MacroRunner | undefined;
  readonly macroRegistry?: ReadonlySet<DefKey> | undefined;
  readonly importTriggers?: ReadonlySet<DefKey> | undefined;
  readonly macroOptions?: Readonly<Record<string, unknown>> | ((macroId: DefKey) => unknown) | undefined;
  readonly readImportMeta?: ((index: number) => ImportMetaView | undefined) | undefined;
  readonly maxMacroDepth?: number | undefined;
  /** true: run tv-verify-tir fully on every module (including the checker ⇄ Lean Subtype cross-check of original nodes; divergences are collected, not fatal); otherwise only macro expansions */
  readonly verifyFull?: boolean | undefined;
  /** Compile-time platform constant table (boolean entries feed the t3-normalize dead branch pruning) */
  readonly platformConsts?: ReadonlyMap<DefKey | string, PlatformConstValue> | undefined;
  readonly t4Helpers?: T4DesugarHelpers | undefined;
  readonly t5Options?: T5BindOptions | undefined;
  /** Input of lib → std binding (lib module set and std annotation table, t5-stdbind.ts); absent means lib references are not rewritten */
  readonly stdBind?: StdBindEnv | undefined;
  /** Module keys of lib files: without stdBind, calls of ambient lib members do not pack rest arguments (t5-rest.ts) */
  readonly libModules?: ReadonlySet<ModuleKey> | undefined;
  /** Display path for diagnostics (default moduleKey) */
  readonly file?: string | undefined;
  /** Optional UTF-8 line start table of the original source (default computed from origBytes, or tirSeg.lineStarts) */
  readonly origLineStarts?: Uint32Array | undefined;
  /** Optional original source UTF-8 bytes (for exact columns over multi-byte code points) */
  readonly origBytes?: Uint8Array | undefined;
  /** true: the compacted HIR segment is allocated as SharedArrayBuffer (default follows the buffer type of the input tirSeg) */
  readonly sharedHir?: boolean | undefined;
}

export interface ModuleCompileSuccess {
  readonly ok: true;
  readonly hirSeg: TreeSeg;
  readonly macroDeps: readonly ModuleKey[];
  /** Project files read by macros of this module: t2 here has no project context (NO_PROJECT), so always empty; DriverFrontendPool merges those of MacroWorker expansions */
  readonly macroInputs: readonly MacroInput[];
  readonly subtypeDivergences: readonly SubtypeDivergence[];
  /** Macro warnings of this module (severity "warning", located on the original source): printed, never fail the build. Empty without macros. */
  readonly warnings: readonly FrontendDiag[];
}

export interface ModuleCompileFailure {
  readonly ok: false;
  /** Diagnostics located at original source lines and columns, deterministically sorted by (file, line, col, code, message) */
  readonly diagnostics: readonly FrontendDiag[];
  readonly rawDiagnostics: readonly RawDiag[];
}

export type ModuleCompileResult = ModuleCompileSuccess | ModuleCompileFailure;

// ---- 2. Internal helpers without global state ----

/** T3 folds only these. The copy is also a round's stable view of a table its caller may edit. */
export function booleanPlatformConsts(
  raw: ReadonlyMap<DefKey | string, PlatformConstValue> | undefined,
): ReadonlyMap<DefKey | string, boolean> | undefined {
  if (raw === undefined || raw.size === 0) return undefined;
  const out = new Map<DefKey | string, boolean>();
  for (const [k, v] of raw.entries()) {
    if (typeof v === "boolean") {
      out.set(k, v);
    }
  }
  return out.size > 0 ? out : undefined;
}

function resolveModuleRawDiagnostics(
  rawList: readonly RawDiag[],
  origLineStarts: Uint32Array | undefined,
  origBytes: Uint8Array | undefined,
): FrontendDiag[] {
  return sortDiagnostics(rawList.map((raw) => resolveRawDiag(raw, origLineStarts, origBytes)));
}

// ---- 3. Single-module single-pass Worker pure function compileModuleTirToHir ----

/**
 * Retargets import records from the source form (module + public export name) to declaration keys, which is all later passes see; macros (t2) need the source form, so this runs after them. Macro-appended records that already
 * name a declaration are left alone. When the target module changes, a namespace import of the original module is kept: the re-exporting module may still form a cycle (mayBeEnteredEarly in t6-tdz).
 */
function bindImports(work: WorkSeg, program: ProgramIndex): void {
  const written = program.segments.get(work.moduleKey)?.importCount ?? 0;
  for (let i = 0, count = work.importCount; i < count; i++) {
    const { moduleKey, declPath, defKey, kind } = work.getImport(i);
    const target = i >= written && program.decls.declares(defKey) ? undefined : program.decls.exportKey(moduleKey, declPath);
    if (target === undefined || target === defKey) continue;
    const to = splitDefKey(target);
    work.retargetImport(i, to.moduleKey, to.declPath, kind);
    if (to.moduleKey !== moduleKey && kind !== IMP_TYPE) work.addImport(moduleKey, "", IMP_NAMESPACE);
  }
}

export function compileModuleTirToHir(
  input: ModuleCompileInput,
): ModuleCompileResult {
  const tirSeg = input.tirSeg;
  if (tirSeg.stage !== "tir") {
    throw new Error(
      `compileModuleTirToHir: expected input TreeSeg at stage "tir" for "${tirSeg.moduleKey}", got "${tirSeg.stage}"`,
    );
  }
  const program = input.program;
  const moduleKey = input.moduleKey ?? tirSeg.moduleKey;
  const file = input.file ?? (moduleKey as string);
  const macros: MacroRunner =
    input.macros ?? new NoopMacroRunner();

  const origLineStarts =
    input.origLineStarts ??
    (input.origBytes !== undefined ? computeLineStartsUtf8(input.origBytes) : tirSeg.lineStarts);

  // Copy into one mutable WorkSeg; the sealed tirSeg and its AlignedBuffer8 stay read-only.
  const work = input.expandedWork ?? WorkSeg.fromTir(tirSeg);
  const typeTable = work.types; // decoded once for t2..t6; compactWorkSeg encodes it once at sealing

  // Pass 1: t2-macro (O(1) fast path without macro calls and explicit registry)
  const preMacroTypeCount = typeTable.size; // types before this were model-checked at the checker mapping
  const t2Res = input.startStage === "T3" ? { ok: true as const, expandedCount: 0, macroDeps: [], warnings: [] } : runT2Macro({
    stdBind: input.stdBind,
    work,
    typeTable,
    program,
    macros,
    macroRegistry: input.macroRegistry,
    importTriggers: input.importTriggers,
    macroOptions: input.macroOptions,
    readImportMeta: input.readImportMeta,
    maxDepth: input.maxMacroDepth,
    file,
  });

  if (!t2Res.ok) {
    const resolved = resolveModuleRawDiagnostics(t2Res.rawDiagnostics, origLineStarts, input.origBytes);
    return {
      ok: false,
      diagnostics: resolved,

      rawDiagnostics: t2Res.rawDiagnostics,
    };
  }

  // Pass 2: tv-verify-tir: modules without macro expansion are skipped in O(1) (the checker TIR is guaranteed by the subset check and type mapping); with expansions
  // only macro-made nodes and types interned after the macros are checked; --verify-full checks every module fully and collects subtypeDivergences of original nodes. Checking runs on a copy of the type table
  // (interface / class expansion interns new types), leaving this segment's live table untouched.
  const verifyFull = input.verifyFull === true;
  let subtypeDivergences: readonly SubtypeDivergence[] = [];
  if (t2Res.expandedCount > 0 || verifyFull) {
    const verifyTable = typeTable.clone();
    const tvRes = verifyTirSeg(work, {
      typeTable: verifyTable,
      typeCtx: new LocalProgramTypeContext(program, verifyTable, undefined, work),
      verifyFull,
      preMacroTypeCount,
    });

    if (!tvRes.ok) {
      // An internal contract error with no macro-made node (the original TIR from the checker is broken) is escalated to a clear ICE.
      const hasOnlyNonMacroIce =
        !work.hasMacroCalls &&
        t2Res.expandedCount === 0 &&
        tvRes.diagnostics.every((d) => d.isInternalContractError && (d.expansionId as number) === 0);
      if (hasOnlyNonMacroIce) {
        const first = tvRes.diagnostics[0]!;
        throw new Error(
          `[ICE] tv-verify-tir rejected non-macro TIR segment "${moduleKey}" (${first.code} at #${first.nodeId}): ${first.message}`,
        );
      }

      const rawVerifyDiags = verifyDiagsToRaw(tvRes.diagnostics, file, work);
      const resolved = resolveModuleRawDiagnostics(rawVerifyDiags, origLineStarts, input.origBytes);
      return {
        ok: false,
        diagnostics: resolved,

        rawDiagnostics: rawVerifyDiags,
      };
    }
    subtypeDivergences = tvRes.divergences;
  }
  bindImports(work, program);
  const localTypeCtx = new LocalProgramTypeContext(program, typeTable, undefined, work);
  const boolPlatformConsts = booleanPlatformConsts(input.platformConsts);

  // Pass 3: t3-normalize (template/shorthand/label/assertion normalization, HK_STR_JOIN flattening, dead branch pruning by platform constants)
  runT3Normalize(work, {
    types: typeTable,
    typeCtx: localTypeCtx,
    platformConsts: boolPlatformConsts,
  });

  // Pass 4: t4-desugar (destructuring patterns, optional chain/compound and logical assignment/increment, using/for-of fast path and HK_LOOP)
  // References to std language items in this segment: shared by t4 (key array of for..in) and t5, one import record per item.
  const langItem = langItemFor(input, program);
  runT4Desugar(work, typeTable, t4HelpersFor(input, program, langItem));

  // Pass 5: t5-bind (library primitive binding, lib → std implementations (only when the program closure has std and the session passes stdBind),
  // #private, super.x, delete, dynamic import, spread and HK_CALL_* typing, arguments packed once by the callee implementation signature)
  const flatLib = input.stdBind === undefined ? input.libModules : undefined;
  const libFiles = input.stdBind?.libModules ?? input.libModules;
  const t5Opts: T5BindOptions = {
    ...input.t5Options,
    typeCtx: input.t5Options?.typeCtx ?? localTypeCtx,
    libModules: input.t5Options?.libModules ?? flatLib,
    stdBind: input.t5Options?.stdBind ?? input.stdBind,
    langItem: input.t5Options?.langItem ?? langItem,
    libFiles: input.t5Options?.libFiles ?? libFiles,
  };
  const t5Stats = runT5Bind(work, typeTable, program, t5Opts);
  if (t5Stats.diagnostics.length > 0) {
    // t5 diagnostics for constant regexes and Worker entries.
    const raw: RawDiag[] = t5Stats.diagnostics.map((d) => ({ code: d.code, message: d.message, file, utf8Pos: d.pos, utf8End: d.pos }));
    const resolved = resolveModuleRawDiagnostics(raw, origLineStarts, input.origBytes);
    return { ok: false, diagnostics: resolved, rawDiagnostics: raw };
  }

  // Pass 6: t6-closures (t6-classes merges class fields/static blocks/@new factories + t6-closures types captures/boxes/arrow this/reads and writes)
  runT6Classes(work, { types: typeTable, program, stdIndex: t5Opts.stdBind?.index, langItem });
  runT6Closures(work, { types: typeTable, program, langItem }); // SEC_PARAMS are written where shells are stripped

  // Final post-order compaction and the STAGE_HIR 55-node gate.
  const wantShared = input.sharedHir ?? isSharedBuffer(tirSeg.backing().buffer);
  const hirSeg = compactWorkSeg(work, "hir", wantShared);
  const hirVerify = verifyHirSeg(hirSeg);
  if (!hirVerify.ok) {
    throw new HirContractIceError(moduleKey, hirVerify.diagnostics);
  }

  return {
    ok: true,
    hirSeg,
    macroDeps: t2Res.macroDeps,
    macroInputs: [],
    subtypeDivergences,
    warnings: sortDiagnostics(t2Res.warnings.map((raw) => resolveRawDiag(raw, origLineStarts, input.origBytes))),
  };
}

// ---- 4. Stateless adapter to FrontendHost.workers (WorkerModulePayload -> WorkerModuleReply) ----

export interface WorkerModuleTaskPayload extends WorkerModulePayload, ExpansionInput {
  readonly file?: string | undefined;
  readonly origLineStarts?: Uint32Array | undefined;
  readonly origBytes?: Uint8Array | undefined;
}

export type WorkerModuleTaskReply =
  | {
      readonly ok: true;
      readonly hirBacking: AlignedBuffer8;
      readonly macroDeps: readonly ModuleKey[];
      readonly macroInputs: readonly MacroInput[];
      readonly subtypeDivergences: readonly SubtypeDivergence[];
      /** Macro warnings (severity "warning"); absent when there are none. */
      readonly warnings?: readonly FrontendDiag[] | undefined;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly FrontendDiag[];
      readonly macroInputs?: readonly MacroInput[] | undefined;
    };

export interface WorkerHandlerEnv {
  /** In-process dispatch passes the in-memory assembly index directly (so each task does not restore it from bytes and re-decode TIR segments) */
  readonly program?: ProgramIndex | undefined;
  readonly macros?: MacroRunner | undefined;
  readonly macroRegistry?: ReadonlySet<DefKey> | undefined;
  readonly importTriggers?: ReadonlySet<DefKey> | undefined;
  readonly macroOptions?: Readonly<Record<string, unknown>> | ((macroId: DefKey) => unknown) | undefined;
  readonly readImportMeta?: ((index: number) => ImportMetaView | undefined) | undefined;
  readonly maxMacroDepth?: number | undefined;
  readonly platformConsts?: ReadonlyMap<DefKey | string, PlatformConstValue> | undefined;
  readonly t4Helpers?: T4DesugarHelpers | undefined;
  readonly t5Options?: T5BindOptions | undefined;
  readonly stdBind?: StdBindEnv | undefined;
  readonly libModules?: ReadonlySet<ModuleKey> | undefined;
  readonly sharedHir?: boolean | undefined;
}

export function executeWorkerModulePayload(
  payload: WorkerModuleTaskPayload,
  env?: WorkerHandlerEnv,
): WorkerModuleTaskReply {
  const res = compileModuleTirToHir({
    moduleKey: payload.moduleKey,
    tirSeg: decodeTreeSeg(payload.tirBacking),
    expandedWork: payload.expandedWork, startStage: payload.startStage,
    program: env?.program ?? ProgramIndex.fromBacking(payload.programBacking, payload.moduleTirBackings),
    verifyFull: payload.verifyFull,
    file: payload.file,
    origLineStarts: payload.origLineStarts,
    origBytes: payload.origBytes,
    macros: env?.macros,
    macroRegistry: env?.macroRegistry,
    importTriggers: env?.importTriggers,
    macroOptions: env?.macroOptions,
    readImportMeta: env?.readImportMeta,
    maxMacroDepth: env?.maxMacroDepth,
    platformConsts: env?.platformConsts,
    t4Helpers: env?.t4Helpers,
    t5Options: env?.t5Options,
    stdBind: env?.stdBind,
    libModules: env?.libModules,
    sharedHir: env?.sharedHir,
  });

  if (!res.ok) {
    return {
      ok: false,
      diagnostics: res.diagnostics,
    };
  }

  return {
    ok: true,
    hirBacking: res.hirSeg.backing(),
    macroDeps: res.macroDeps,
    macroInputs: res.macroInputs,
    subtypeDivergences: res.subtypeDivergences,
    ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
  };
}

/**
 * t4 helpers: with std in the program, `using` desugaring builds std's SuppressedError when disposal fails (`@lib SuppressedError`,
 * `new SuppressedError(release error, previous error)`; the import is added on first use). Without std there is no helper and t4-loops reports an internal error.
 */
function t4HelpersFor(input: ModuleCompileInput, program: ProgramIndex, langItem: LangItemLookup | undefined): T4DesugarHelpers | undefined {
  const base = input.t4Helpers;
  const index = input.stdBind?.index;
  if (index === undefined) return base;
  const refs = new Map<string, DefRef>();
  const refOf = (work: WorkSeg, t: StdBindTarget, kind: number, ty: LocalTypeId): DefRef => {
    let ref = refs.get(t.def);
    if (ref === undefined) {
      const { moduleKey, declPath } = splitDefKey(t.def);
      ref = work.addImport(moduleKey, declPath, kind, ty);
      refs.set(t.def, ref);
    }
    return ref;
  };
  const suppressed = index.lib.get(SUPPRESSED_ERROR_LIB_KEY);
  const objectRest = index.lang.get(OBJECT_REST_LANG);
  return {
    ...base,
    langItem: base?.langItem ?? langItem,
    emitSuppressedError: base?.emitSuppressedError ?? (suppressed !== undefined && suppressed.kind === "class"
      ? (ctx, disposeErr, primaryErr) => {
        const classTy = ctx.typeTable.internClass(suppressed.def, []);
        return ctx.ed.newDirect(classTy, refOf(ctx.work, suppressed, IMP_CLASS, classTy), [disposeErr, primaryErr]);
      }
      : undefined),
    emitObjectRest: base?.emitObjectRest ?? (objectRest !== undefined && objectRest.kind === "function"
      ? (ctx, srcExpr, excludedKeys, restType, dynamicKeys = []) => {
        const strTy = ctx.typeTable.internString();
        const keys = [...excludedKeys.map((k) => ctx.ed.litStr(strTy, k)), ...dynamicKeys];
        const fnTy = importDeclType(program, ctx.typeTable, objectRest.def);
        const call = ctx.ed.callDirect(restType, refOf(ctx.work, objectRest, IMP_FUNC, fnTy), [srcExpr, ctx.ed.arrayLit(ctx.typeTable.internArray(strTy, false), keys)]);
        return call;
      }
      : undefined),
  };
}

/**
 * Direct calls of t5 to std language items (t5-lang.ts): the reference of an item in this segment when the program has it, either this module's own declaration (a std module using its own item)
 * or an import record (added on first use, then reused).
 */
function langItemFor(input: ModuleCompileInput, program: ProgramIndex): LangItemLookup | undefined {
  const index = input.stdBind?.index;
  if (index === undefined) return undefined;
  const refs = new Map<string, LangItemRef>();
  return (work, types, name) => {
    const t = index.lang.get(name);
    if (t === undefined) return undefined;
    let item = refs.get(name);
    if (item === undefined) {
      const { moduleKey, declPath } = splitDefKey(t.def);
      const type = importDeclType(program, types, t.def);
      let ref: DefRef | undefined;
      if (moduleKey === work.moduleKey) {
        const decl = program.decls.resolveAndGet(t.def);
        if (decl !== undefined) ref = makeLocalDefRef(decl.declIndex);
      }
      item = { ref: ref ?? work.addImport(moduleKey, declPath, t.kind === "class" ? IMP_CLASS : IMP_FUNC, type), type };
      refs.set(name, item);
    }
    return item;
  };
}

/** Imports the type of a std declaration from its TIR segment into this segment's type table (new import records carry it). */
function importDeclType(program: ProgramIndex, table: TypeTable, def: DefKey): LocalTypeId {
  const decl = program.decls.resolveAndGet(def);
  if (decl === undefined) return NO_TYPE;
  return new ForeignTypeImporter(program, table).importType(decl.moduleKey, decl.localTypeId);
}
