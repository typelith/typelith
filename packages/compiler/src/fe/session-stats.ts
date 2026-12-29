import type { HirMetadata } from "./base.ts";
// Part of FrontendSession: early-cutoff statistics and failure output helpers.

import { TreeSeg, type AlignedBuffer8, type ModuleKey } from "../hir/index.ts";
import { ProgramIndex } from "./assemble/program.ts";
import { findNativeBaseViolations } from "./assemble/classes.ts";
import type { FrontendDiag, RawDiag, ReadonlyFileSystem } from "./base.ts";
import type { MacroInput } from "./macro-input.ts";
import { TSS1085, computeLineStartsUtf8, resolveRawDiag, sortDiagnostics } from "./diag.ts";
import { readSourceBytes } from "./session-graph.ts";
import { nativeAppModuleKeys, type ProjectSpec, type ResolveProjectSpecOptions } from "./spec/module-keys.ts";
import type { FrontendCompileStats, FrontendFailureOutput, ResolvedModuleRecord } from "./session-types.ts";

export interface HirCacheHit extends HirMetadata {
  readonly hirSeg: TreeSeg;
  readonly macroDeps: readonly ModuleKey[];
  readonly macroInputs: readonly MacroInput[];
}

export function encodeUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function rawDiagWithSource(raw: RawDiag, fs: ReadonlyFileSystem): FrontendDiag {
  const bytes = readSourceBytes(fs, raw.file);
  return resolveRawDiag(raw, bytes !== undefined ? computeLineStartsUtf8(bytes) : undefined, bytes);
}

export function isProjectSpecInstance(val: ProjectSpec | ResolveProjectSpecOptions): val is ProjectSpec {
  return (
    "libFiles" in val &&
    "enabledCapabilities" in val &&
    "platformFileSet" in val &&
    "libFileSet" in val
  );
}

export function emptyStats(totalModules = 0): FrontendCompileStats {
  return {
    totalModules,
    tirCacheHits: 0,
    hirCacheHits: 0,
    checkerEmittedModules: 0,
    workerCompiledModules: 0,
    earlyCutoffSavedModules: 0,
  };
}

/** TSS1085: user classes that extend a class of a native application module; the position is the base expression after `extends` (findNativeBaseViolations in classes.ts). */
export function nativeBaseDiagnostics(
  index: ProgramIndex, spec: ProjectSpec, byModule: ReadonlyMap<ModuleKey, ResolvedModuleRecord>,
): FrontendDiag[] {
  const nativeModules = nativeAppModuleKeys(spec);
  const specifierOf = new Map([...spec.platformModules.values()].map((m) => [m.moduleKey, m.specifier] as const));
  return findNativeBaseViolations(index.classes, index.decls, index.segments, nativeModules).map((v) => {
    const rec = byModule.get(v.cls.moduleKey);
    const name = v.cls.name === "" ? "an anonymous class" : `Class '${v.cls.name}'`;
    const message = `${name} cannot extend '${v.base.name}' from native module '${specifierOf.get(v.base.moduleKey) ?? v.base.moduleKey}': `
      + "its objects are allocated by Rust (not SlotObjects) and native classes cannot be subclassed in TypeScript; wrap the native object in a field instead.";
    return resolveRawDiag({ code: TSS1085, message, file: rec?.filePath ?? v.cls.moduleKey, utf8Pos: v.pos, utf8End: v.pos }, rec?.origLineStarts, rec?.origBytes);
  });
}

export function makeFailureOutput(
  diagnostics: readonly FrontendDiag[],
  stats: FrontendCompileStats,
  program?: ProgramIndex,
): FrontendFailureOutput {
  const emptyMap = new Map<ModuleKey, TreeSeg>();
  return {
    ok: false,
    diagnostics: sortDiagnostics(diagnostics),
    program,
    tirModules: emptyMap,
    hirModules: emptyMap,


    reusedModules: new Set<ModuleKey>(),
    subtypeDivergences: [],
    stats,
  };
}

/** TIR segments of other modules that a Worker decodes on demand (source of foreign types) */
export function tirBackingsOf(segs: ReadonlyMap<ModuleKey, TreeSeg>): Map<ModuleKey, AlignedBuffer8> {
  const out = new Map<ModuleKey, AlignedBuffer8>();
  for (const [mod, seg] of segs) out.set(mod, seg.backing());
  return out;
}

/** Modules whose HIR segment in this round is not the same instance as last round (recompiled or a different cache entry) */
export function changedSegments(prev: ReadonlyMap<ModuleKey, TreeSeg>, next: ReadonlyMap<ModuleKey, TreeSeg>): Set<ModuleKey> {
  const out = new Set<ModuleKey>();
  for (const [mod, seg] of next) if (prev.get(mod) !== seg) out.add(mod);
  return out;
}

export function moduleEdgesFingerprint(m: ResolvedModuleRecord): string {
  return `${m.staticDeps.join("\0")}\x01${m.reExportDeps.join("\0")}\x01${m.workerDeps.join("\0")}`;
}

export function snapshotUserEdges(modules: readonly ResolvedModuleRecord[]): Map<ModuleKey, string> {
  const out = new Map<ModuleKey, string>();
  for (let i = 0; i < modules.length; i++) {
    const m = modules[i]!;
    out.set(m.moduleKey, moduleEdgesFingerprint(m));
  }
  return out;
}

export function sameUserEdges(modules: readonly ResolvedModuleRecord[], prev: ReadonlyMap<ModuleKey, string>): boolean {
  if (modules.length !== prev.size) return false;
  for (let i = 0; i < modules.length; i++) {
    const m = modules[i]!;
    if (prev.get(m.moduleKey) !== moduleEdgesFingerprint(m)) return false;
  }
  return true;
}

export function countEarlyCutoffSavedModules(
  reusedTirModules: ReadonlySet<ModuleKey>,
  earlyCutoffModules: ReadonlySet<ModuleKey>,
  depsByModule: ReadonlyMap<ModuleKey, readonly ModuleKey[]>,
): number {
  if (reusedTirModules.size === 0 || earlyCutoffModules.size === 0) return 0;
  // Everything that reaches a cutoff module, walked from those modules back (import cycles included)
  const dependents = new Map<ModuleKey, ModuleKey[]>();
  for (const [mod, deps] of depsByModule) {
    for (const dep of deps) {
      const of = dependents.get(dep);
      if (of === undefined) dependents.set(dep, [mod]);
      else of.push(mod);
    }
  }
  const reached = new Set<ModuleKey>();
  const queue = [...earlyCutoffModules];
  for (let i = 0; i < queue.length; i++) {
    for (const mod of dependents.get(queue[i]!) ?? []) {
      if (!reached.has(mod)) { reached.add(mod); queue.push(mod); }
    }
  }

  let saved = 0;
  for (const mod of reusedTirModules) {
    if (reached.has(mod)) saved++;
  }
  return saved;
}
