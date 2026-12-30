import { objectTarget } from "./toolchain/toolchain.ts";
import { targetFacts } from "../util/target.ts";
import { valueCodec } from "../emit/ir/m5-value-codec.ts";
import type { CompiledUnit } from "./workers/worker-tasks.ts";
import { InlineArchive, type InlineBitcode } from "./toolchain/liblith.ts";
import { tagNativeReachability } from "./cache/frontend-store.ts";
import { moduleEnvironment, moduleKeyOf } from "./cache/module.ts";
import { hashParts } from "./cache/keys.ts";
import { ReleaseNumbering } from "../emit/ir/m5-numbering.ts";
// @typelith/compiler/driver: one end-to-end dev build:
//   FrontendSession output (HIR + AssembledProgram) → dev MIR pipeline (m1 → m3 default instances → four m4 passes) → m5 units
//   (mod_*.ll per module, lith_support.ll, prog_root.ll) → a .o per unit with its own LLVMContext (optionally through tier0 L6) → lld + liblith.a.
// Two paths with byte-identical output (test/driver-pool.test.mjs):
//   - serial (no pool): emit all units, then run LLVM on each;
//   - shared task pool (with pool, scheduler.ts + worker-tasks.ts): one task for each support unit and each module (a module task goes from HIR
//     to .o in a Worker); when all are done the main thread emits the program root (it needs the symbol tables of all units) and submits it as one more task.
// Determinism: the unit order is fixed (support units, modules by initOrder, program root), whatever finishes first. The reported error is also the one the serial path would report
// (emission errors first, the first in module order; only then LLVM errors, the first in unit order).

import type { Llvm } from "./codegen/backend.ts";
import { TreeSeg, isLocalDefRef, type ReadableSeg } from "../hir/index.ts";
import type { ProgramIndex, AssembledProgram } from "../fe/assemble/program.ts";
import { type EntryForm, emitModuleUnit, emitProgRoot, thunkDemand, initDefKey } from "../emit/runtime/m5-program-units.ts";
import { emitSupportUnit } from "../emit/ir/m5-support.ts";
import { loadAbiManifest, type RtBindingTable } from "../emit/runtime/rt-signature.ts";
import { RUNTIME_SYMBOLS_ENTRY, bindNativeApps, intlGroupsOf, type IntlDataFile, type NativeBindings } from "../emit/runtime/m5-native-app.ts";
import { nativeModuleKey } from "../fe/spec/module-keys.ts";
import { UnitBuilder, type EmittedUnit, type UnitSymbolTable } from "../emit/ir/m5-unit.ts";
import { instanceView, type MirInstance } from "../mir/optimization/m3-instantiate.ts";
import { referencesOf } from "../mir/legalization/m4-references.ts";
import { MirIce } from "../mir/verification/ice.ts";
import { sharedBacking } from "./workers/fe-pool.ts";
import { instantiateModuleDev, lowerModuleMir1, lowerProgramDev, type ModuleMirInstances } from "../mir/pipeline/dev-pipeline.ts";
import { programViewOf, type LangItems, type LibItems, type ProgramView } from "../mir/ir/program-view.ts";
import type { DriverHost } from "./host.ts";
import type { IntlDataProvider } from "./project/intl-data.ts";
import { compileUnitCached, crashDirOf, objFromL6, type MachineSpec, type ObjCache } from "./codegen/llvm-task.ts";
import type { LiblithManifest, Toolchain } from "./project/prefix.ts";
import type { TaskPool } from "./workers/scheduler.ts";
import type { BuildContextWire, CodegenReply, DriverReply, DriverTask, WorkerCacheSpec } from "./workers/worker-tasks.ts";
import { compareLex } from "../hir/ids.ts";

export interface BackendInput {
  readonly assets?: ReadonlyMap<string, string> | undefined;
  readonly hirModules: ReadonlyMap<string, ReadableSeg>;
  readonly sourceBytes?: ReadonlyMap<string, Uint8Array> | undefined;
  readonly program: AssembledProgram;
  readonly index?: ProgramIndex;
  /** std index (language item table): the dev chain always compiles std along (stdClosure of the front end, post-t6 reachability); without it the back end reports an ICE. */
  readonly std?: { readonly modules?: readonly string[]; readonly index: { readonly lang: LangItems; readonly lib?: LibItems | undefined; readonly methodValueLang?: LangItems | undefined } } | undefined;
}

/** The part of the liblith.a manifest that emission needs (layout hash, guard symbol, AbiManifestV1, native app modules). */
export interface EmissionManifest extends Pick<LiblithManifest, "layoutHash" | "layoutSymbol"> {
  readonly triple?: string | undefined;
  readonly inspect?: boolean | undefined;
  readonly entryNames?: readonly string[] | undefined;
  readonly entryForm?: EntryForm | undefined;
  readonly hot?: boolean | undefined;
  readonly fixedProgram?: boolean | undefined;
  readonly inlineMembers?: LiblithManifest["inlineMembers"];
  readonly pointerWidth?: 32 | 64 | undefined;
  readonly abi?: LiblithManifest["abi"] | undefined;
  readonly nativeFns?: LiblithManifest["nativeFns"] | undefined;
  readonly nativeClasses?: LiblithManifest["nativeClasses"] | undefined;
  readonly framePointers?: boolean | undefined;
  readonly debugInfo?: boolean | undefined;
  /** Emit DWARF line tables with compile-time 1-based UTF-16 columns (m5-debug.ts). Implies framePointers. */
  readonly lineTables?: boolean | undefined;
}

/** Whole-program context of module emission: views, runtime entry bindings and native app bindings (read-only; the serial path and each Worker build one, with equal results). */
export interface EmissionContext {
  readonly program: AssembledProgram;
  readonly view: ProgramView;
  readonly entryInitOrders: readonly (readonly string[])[];
  readonly hirModules: ReadonlyMap<string, ReadableSeg>;
  readonly sourceBytes?: ReadonlyMap<string, Uint8Array> | undefined;
  readonly rt: RtBindingTable | undefined;
  readonly native: NativeBindings;
  /** The archive (liblith.a manifest) declares the hot capability: dev module units get replaceable function slots. */
  readonly hot: boolean;
  readonly lineTables: boolean;
}

export function nativeReachability(fns: readonly import("../emit/runtime/m5-native-app.ts").NativeAppFn[]) {
  const fn = (program: AssembledProgram, lib?: LibItems) => {
    const view = programViewOf(program, undefined, undefined, lib);
    const { entries } = bindNativeApps(view, fns, [], nativeModuleKey);
    return (def: string) => {
      const target = entries.get(def);
      if (target === undefined || "opaqueToString" in target) return undefined;
      return { wrapper: target.resultWrapper, completion: target.completion === true };
    };
  };
  const fingerprint = hashParts(
    "lith:native-reachability",
    fns.map(f => hashParts("native-binding", [
      f.module, f.symbol, f.resultKind, f.payloadKind ?? "", String(f.completion), f.abiFingerprint ?? "",
      hashParts("paramKinds", f.paramKinds),
      hashParts("paramWidths", (f.paramWidths ?? []).map(w => String(w))),
    ])).sort(),
  );
  return tagNativeReachability(fn, fingerprint);
}

/** Entries through which std calls lith:internal:runtime: emitted from the AbiManifestV1 carried by liblith.a (m5-rt-bindings.ts). Changes only with the manifest: a resident watch parses it once. */
export function rtBindingsOf(manifest: EmissionManifest): RtBindingTable | undefined {
  return manifest.abi !== undefined ? loadAbiManifest(manifest.abi, manifest.pointerWidth) : undefined;
}

export function devEmitContext(fe: BackendInput, manifest: EmissionManifest, preParsedRt = rtBindingsOf(manifest), hotLayout = manifest.hot === true): EmissionContext {
  const width = preParsedRt?.pointerWidth ?? manifest.pointerWidth;
  const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules, fe.std?.index.lib, fe.std?.index.methodValueLang, hotLayout, manifest.inspect === true, manifest.fixedProgram, width === undefined ? undefined : targetFacts(width));
  const rt = preParsedRt === undefined ? undefined : { ...preParsedRt, triple: manifest.triple };
  // Declarations of native app modules (lith:internal:system, manifest-derived lith:native:<name>) ↔ `lithapp_*` entries and native classes of the liblith.a manifest (m5-native-app.ts).
  // Specifier → ModuleKey uses the same nativeModuleKey as the front end registration.
  const native = bindNativeApps(view, manifest.nativeFns ?? [], manifest.nativeClasses ?? [], nativeModuleKey);
  const projections = new Map<string, import("../emit/runtime/rt-signature.ts").AbiRecord>();
  // Projection bodies are synthesized in MIR, in the stub's own module. Follow
  // that edge here even when the manifest first becomes available at emission.
  let reachableDefs: Set<string> | undefined;
  for (const [def, target] of native.entries) {
    if ("projection" in target && target.projection !== undefined && target.record !== undefined) {
      projections.set(target.projection, target.record);
      if (view.reachableDefs?.has(view.canonical(def))) {
        reachableDefs ??= new Set(view.reachableDefs);
        reachableDefs.add(target.projection);
      }
    }
  }
  return { view: { ...view, projections, reachableDefs: reachableDefs ?? view.reachableDefs, debugInfo: manifest.debugInfo }, program: fe.program, entryInitOrders: fe.program.entryInitOrders, hirModules: fe.hirModules, sourceBytes: fe.sourceBytes, rt, native, hot: manifest.hot === true, lineTables: manifest.lineTables === true };
}

/** DefKeys of the local declarations a module exports (SEC_EXPORTS entries pointing into SEC_DECLS of this segment): dev uses them to decide the closure entry of private functions. */
export function exportedDecls(seg: ReadableSeg | undefined): Set<string> {
  const out = new Set<string>();
  if (seg === undefined) return out;
  for (let i = 0; i < seg.exportCount; i++) {
    const ref = seg.getExport(i).targetDef;
    if (ref !== 0 && isLocalDefRef(ref)) out.add(seg.resolveDefKey(ref));
  }
  return out;
}

/** Modules that have HIR, by initOrder (the module part of the unit order). */
export function devModuleKeys(ctx: Pick<EmissionContext, "view" | "hirModules">): string[] {
  return ctx.view.initOrder.filter((k) => ctx.hirModules.has(k));
}

/** Dev MIR pipeline + module unit emission for one module (Worker task; the same as lowerProgramDev does module by module). */
export function devModuleUnit(ctx: EmissionContext, moduleKey: string, framePointers = false, lineTables = ctx.lineTables, sourceBytes = ctx.sourceBytes?.get(moduleKey)): EmittedUnit {
  const seg = ctx.hirModules.get(moduleKey);
  if (seg === undefined) throw new Error(`devModuleUnit: no HIR for module ${moduleKey}`);
  const mir1 = lowerModuleMir1(seg, ctx.view);
  const instances = instantiateModuleDev(ctx.view, mir1);
  const live = liveInstances(ctx.view, instances);
  // COFF (lld-link) checks undefined symbols before /opt:ref GC, so dead functions that reference
  // unlinked modules' symbols cannot sit in dev .o files as they do on ELF (--gc-sections) / Mach-O (-dead_strip).
  const coff = ctx.rt?.triple !== undefined && objectTarget(ctx.rt.triple).format === "coff";
  return emitModuleUnit(ctx.view, mir1, coff ? live : instances, ctx.rt, ctx.native, { rootInstances: new Set(live), pruneDead: coff, exported: exportedDecls(seg), hot: ctx.hot, framePointers: framePointers || lineTables, lineTables, sourceBytes });
}

/**
 * The Intl data pack the program root needs: none when the used feature groups (intlGroupsOf, by reachability) are empty (the root emits only placeholder symbols). With groups and no provider the build fails;
 * an empty pack is never linked.
 */
export interface IntlDataRequest {
  readonly provider: IntlDataProvider | undefined;
  readonly workDir: string;
}

function intlDataOf(ctx: EmissionContext, units: readonly UnitSymbolTable[], intl: IntlDataRequest | undefined): IntlDataFile | undefined {
  return intlDataForGroups(intlGroupsOf(ctx.native, units), intl);
}

export function intlDataForGroups(groups: readonly string[], intl: IntlDataRequest | undefined): IntlDataFile | undefined {
  if (groups.length === 0) return undefined;
  if (intl?.provider === undefined) {
    throw new Error(`This program uses Intl (feature groups: ${groups.join(", ")}) but the build was given no Intl data provider; refusing to link an empty data package.`);
  }
  return intl.provider(groups, intl.workDir);
}

/** Follow MIR edges before emission, including synthesized coroutine steps. */
export function liveInstances(view: ProgramView, instances: readonly MirInstance[],
    refs: (inst: MirInstance) => ReadonlySet<string> = inst => referencesOf(view, inst).defs): MirInstance[] {
  if (view.reachableDefs === undefined) return [...instances];
  const byDef = new Map(instances.map(i => [view.canonical(i.defKey), i]));
  const live = view.reachableDefs;
  const pending = instances.filter(i => live.has(i.defKey) || i.defKey === initDefKey(i.module.moduleKey));
  const seen = new Set<MirInstance>();
  while (pending.length > 0) {
    const inst = pending.pop()!;
    if (seen.has(inst)) continue;
    seen.add(inst);
    for (const def of refs(inst)) {
      const target = byDef.get(def);
      if (target !== undefined) pending.push(target);
    }
  }
  return instances.filter(i => seen.has(i));
}

/**
 * JIT host: a program that asks for the runtime's JIT symbol table (`lithrt_runtime_symbols`, lith:internal:jit runtimeSymbols)
 * links every platform entry of its archive's manifest (`lithapp_*`) into the table's platform half, so whatever a
 * closed-world program JIT-linked in this process (a MacroWorker) calls is there. Other programs link none.
 */
export function platformSymbolsOf(manifest: Pick<EmissionManifest, "nativeFns">, units: readonly UnitSymbolTable[]): string[] {
  if (!units.some((u) => u.requiredRtEntries.includes(RUNTIME_SYMBOLS_ENTRY))) return [];
  return [...new Set((manifest.nativeFns ?? []).map((f) => f.symbol))].sort();
}

function progRootUnit(ctx: EmissionContext, manifest: EmissionManifest, modules: readonly string[], units: readonly CompiledUnit[], intl: IntlDataRequest | undefined, numbering?: ReleaseNumbering): EmittedUnit[] {
  const fp = manifest.framePointers === true || manifest.lineTables === true;
  const builtinThunks = new UnitBuilder("thunks", ctx.rt, { numbering, dev: numbering === undefined, hot: ctx.hot, framePointers: fp });
  const symbols = units.map(u => u.symbols);
  const root = emitProgRoot({
    builtinThunks, numbering, entryNames: manifest.entryNames, entryForm: manifest.entryForm,
    view: ctx.view,
    hot: manifest.hot === true && numbering === undefined,
    patchable: manifest.fixedProgram !== true,
    layoutHash: manifest.layoutHash,
    layoutSymbol: manifest.layoutSymbol,
    modules: modules.filter(m => (ctx.hirModules.get(m)?.roots.length ?? 0) > 0),
    entryInitOrders: ctx.entryInitOrders.map(order => order.filter(m => (ctx.hirModules.get(m)?.roots.length ?? 0) > 0)),
    units: symbols,
    nativeClasses: ctx.native.classes,
    rt: ctx.rt,
    intlData: intlDataOf(ctx, symbols, intl),
    platformSymbols: platformSymbolsOf(manifest, symbols),
    framePointers: fp,
  });
  const thunks = builtinThunks.finish("; built-in method adapters\n");
  return thunks.symbols.definedFunctions.length === 0 ? root : [thunks, ...root];
}

/** The whole-program MIR stage (HIR → MIRᵢ instances per module): lowerProgramDev for dev; release passes releaseLowering of mir/pipeline/release-pipeline.ts. */
export type MirLowering = (view: ProgramView, hirModules: ReadonlyMap<string, ReadableSeg>) => ModuleMirInstances[];

/** Up to .ll only (serial): MIR pipeline + emission. `lowerMir` replaces the MIR pipeline (the release entry; dev by default). */
export function emitDevUnits(
  fe: BackendInput,
  manifest: EmissionManifest,
  lowerMir: MirLowering = lowerProgramDev,
  intl?: IntlDataRequest,
  /** Closed-world emission of release (MIR references decide which adapter entries are needed). By default true when `lowerMir` is not dev's lowerProgramDev; a wrapped dev pipeline (tests) passes false. */
  closedWorld: boolean = lowerMir !== lowerProgramDev,
): EmittedUnit[] {
  const plan = emissionPlan(fe, manifest, lowerMir, intl, closedWorld);
  const units = plan.emitters.map(emit => emit());
  return units.concat(plan.roots(units));
}

function emissionPlan(fe: BackendInput, manifest: EmissionManifest, lowerMir: MirLowering,
  intl: IntlDataRequest | undefined, closedWorld: boolean, initialImage?: CodegenInput["initialImage"]) {
  const fp = manifest.framePointers === true || manifest.lineTables === true;
  const lt = manifest.lineTables === true;
  const base = devEmitContext(fe, manifest, undefined, !closedWorld && manifest.hot === true);
  const mods = lowerMir(base.view, fe.hirModules);
  // What the MIR pipeline decided per function (copies, entries without a result) holds for the emitter too; dev decides nothing
  const ctx = { ...base, view: instanceView(base.view, mods) };
  initialImage?.(ctx, mods);
  const keys = mods.map((m) => m.mir1.moduleKey);
  // Materialize std first in canonical module order. The root still runs
  // initializers in dependency order (keys), independent of object order.
  const std = new Set<string>(closedWorld ? fe.std?.modules : undefined);
  const numbering = closedWorld ? new ReleaseNumbering(ctx.view, ctx.native.classes, valueCodec(manifest.pointerWidth), std) : undefined;
  const emitters = [() => emitSupportUnit(ctx.rt, { framePointers: fp, numbering })];
  const all = mods.flatMap(m => m.instances);
  const live = liveInstances(ctx.view, all);
  const triple = manifest.triple ?? ctx.rt?.triple;
  const coff = triple !== undefined && objectTarget(triple).format === "coff";
  const rootInstances = closedWorld ? undefined : new Set(live);
  const instances = closedWorld || coff ? live : all;
  const demand = closedWorld ? thunkDemand(ctx.view, instances) : undefined;
  const byModule = new Map<MirInstance["module"], MirInstance[]>();
  for (const inst of instances) {
    const group = byModule.get(inst.module);
    if (group === undefined) byModule.set(inst.module, [inst]);
    else group.push(inst);
  }
  const emissionOrder = std.size ? mods.slice().sort((a, b) => {
    const x = a.mir1.moduleKey, y = b.mir1.moduleKey;
    if (!std.has(x) || !std.has(y)) return Number(std.has(y)) - Number(std.has(x));
    return compareLex(x, y);
  }) : mods;
  for (const { mir1 } of emissionOrder) {
    emitters.push(() => emitModuleUnit(ctx.view, mir1, byModule.get(mir1) ?? [], ctx.rt, ctx.native, {
      rootInstances, pruneDead: coff, exported: exportedDecls(fe.hirModules.get(mir1.moduleKey)), demand, numbering,
      hot: ctx.hot, framePointers: fp, lineTables: lt, sourceBytes: lt ? fe.sourceBytes?.get(mir1.moduleKey) : undefined,
    }));
  }
  return { emitters, roots: (units: readonly CompiledUnit[]) => progRootUnit(ctx, manifest, keys, units, intl, numbering) };
}

export type LlvmOptLevel = 1 | 2;

export function llvmLevelForMode(release: boolean): LlvmOptLevel {
  return release ? 2 : 1;
}

export function llvmPipeline(level: LlvmOptLevel): string {
  return `default<O${level}>`;
}

export type DriverPool = TaskPool<DriverTask, DriverReply>;
/** What code generation asks of a pool: the shared one, or the calling thread in its place (inlinePool). */
export interface CodegenPool {
  readonly capacity: number;
  newBatchId(): string;
  run(task: DriverTask, cost: number): Promise<DriverReply>;
}

/** Back end failure, separated by stage (emission = ICE / internal error; LLVM = a unit rejected by LLVM, with the kept path and reproduction command in the message). */
export class BackendStageError extends Error {
  readonly stage: "emit" | "llvm";
  /** MirIce of the emission stage (corpus uses it to separate ICEs from other internal errors). */
  readonly ice: boolean;
  constructor(stage: "emit" | "llvm", ice: boolean, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "BackendStageError";
    this.stage = stage;
    this.ice = ice;
  }
}

export interface CodegenInput {
  /** ORC resolves every relocation and cannot discard unused sections like lld. */
  readonly linker?: "orc" | "lld";
  readonly llvmLevel?: LlvmOptLevel;
  readonly frontend: BackendInput;
  readonly host: DriverHost;
  /** For the serial path. With a pool the main thread does not run LLVM and this may be omitted. */
  readonly llvm?: Llvm | undefined;
  readonly toolchain: Pick<Toolchain, "triple" | "cpu" | "features"> & { readonly liblith?: string | undefined };
  readonly manifest: EmissionManifest;
  /** Work directory for .ll and .o. */
  readonly workDir: string;
  /** tier0 L6; without it LLVM runs every time. */
  readonly objCache?: ObjCache | undefined;
  /** Shared task pool; serial without it. */
  readonly pool?: CodegenPool | undefined;
  /**
   * Replaces the whole-program MIR stage (release: M2 needs the whole program and `--opt-bisect-limit` numbers applications over the whole program, so it cannot be split into per-module Worker tasks). With it,
   * MIR and emission run serially on the main thread and the pool runs only LLVM per unit. Without it this is dev (the pool goes from HIR to .o per module).
   */
  readonly lowerMir?: MirLowering | undefined;
  /** Watch consumes the same M1 and legalized instances as the initial emission. */
  readonly initialImage?: (ctx: EmissionContext, mods: readonly ModuleMirInstances[]) => void;
  /** CLI only needs object paths and unit metadata. */
  readonly discardText?: boolean;
  /** Provider of the Intl data pack (driver/project/intl-data.ts): a program that uses Intl fails to build without it (see intlDataOf). */
  readonly intlData?: IntlDataProvider | undefined;
  /** The user asked for the work directory (`--work-dir`, `--emit obj`): units that hit L6 keep a .ll too; by default it is written only when LLVM really runs. */
  readonly keepLl?: boolean | undefined;
  /** Optional pre-parsed RtBindingTable (watch loop caches it across edits). */
  readonly rt?: RtBindingTable | undefined;
  /** Optional per-module SharedArrayBuffer cache keyed by moduleKey (avoids re-copying unchanged std HIR segments in watch). */
  readonly hirSabCache?: Map<string, { readonly seg: ReadableSeg; readonly sab: BuildContextWire["program"] }> | undefined;
}

export interface CodegenResult {
  readonly units: readonly CompiledUnit[];
  /** .o paths in the order of units. */
  readonly objects: readonly string[];
}

function llvmSettings(input: CodegenInput): { spec: MachineSpec; pipeline: string; keepLl: boolean } {
  const { triple, cpu, features } = input.toolchain;
  const level = input.llvmLevel ?? llvmLevelForMode(false);
  return { spec: { triple, cpu, features, level }, pipeline: llvmPipeline(level), keepLl: input.keepLl === true };
}

/** HIR to all .o files (no linking): throws BackendStageError on failure. */
export async function compileDevObjects(input: CodegenInput): Promise<CodegenResult> {
  input.host.mkdirp(input.workDir);
  if (input.pool && !input.lowerMir && !input.initialImage && input.linker !== "orc") return compilePooled(input, input.pool);
  let archive: InlineArchive | undefined;
  if (input.lowerMir && input.toolchain.liblith !== undefined) {
    if (!input.llvm) throw new Error("release bitcode preparation requires the build LLVM context");
    archive = new InlineArchive(input.llvm, input.manifest.inlineMembers ?? input.host.readFile(input.toolchain.liblith), llvmSettings(input).spec);
  }
  const plan = emitting(() => emissionPlan(input.frontend, input.manifest, input.lowerMir ?? lowerProgramDev,
    { provider: input.intlData, workDir: input.workDir }, input.linker === "orc" || !!input.lowerMir, input.initialImage));
  if (input.pool) return compileUnitsPooled(input, input.pool, plan, archive);
  const units = plan.emitters.map(emit => emitting(emit));
  units.push(...emitting(() => plan.roots(units)));
  return compileSerial(input, units, archive);
}

/** Every task's result, once all have ended: one still running writes into the work directory, which the caller removes. */
async function settled<T>(tasks: readonly Promise<T>[]): Promise<T[]> {
  return (await Promise.allSettled(tasks)).map(r => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  });
}

export function emitting<T>(emit: () => T): T {
  try {
    return emit();
  } catch (e) {
    throw new BackendStageError("emit", e instanceof MirIce, e instanceof Error ? e.message : String(e), e);
  }
}

function compileSerial(input: CodegenInput, units: EmittedUnit[], archive?: InlineArchive): CodegenResult {
  const { host, llvm } = input;
  if (llvm === undefined) throw new Error("compileDevObjects: the serial path needs llvm");
  const { spec, pipeline, keepLl } = llvmSettings(input);
  const crashDir = crashDirOf(host, input.objCache);
  const objects: string[] = [];
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    const llPath = host.join(input.workDir, `${unit.name}.ll`);
    const obj = host.join(input.workDir, `${unit.name}.o`);
    let bytes: Uint8Array;
    try {
      // .ll is written only when LLVM really runs (compileUnitCached), or when keepLl is set
      bytes = compileUnitCached(host, input.objCache, () => llvm, { unit, spec, pipeline, llPath, crashDir, keepLl, inline: archive?.select([unit]) });
    } catch (e) {
      throw new BackendStageError("llvm", false, e instanceof Error ? e.message : String(e), e);
    }
    host.writeFile(obj, bytes);
    objects.push(obj);
  }
  return { units, objects };
}

/** L6 description for the Worker side (each Worker opens its own store from cacheDir). */
function workerCache(input: CodegenInput): WorkerCacheSpec | undefined {
  return input.objCache && { cacheDir: input.objCache.cacheDir, verify: input.objCache.store.verify, objVersion: input.objCache.objVersion };
}

/**
 * One emitted unit: the main thread probes L6 first; a hit produces the .o in place without a task, and only a miss enters the pool.
 * Returns the .o path and, if it entered the pool, the reply.
 */
async function unitThroughPool(input: CodegenInput, pool: CodegenPool, unit: EmittedUnit, inline: InlineBitcode | undefined): Promise<CodegenReply> {
  const { host } = input;
  const settings = llvmSettings(input);
  const objPath = host.join(input.workDir, `${unit.name}.o`);
  const llPath = host.join(input.workDir, `${unit.name}.ll`);
  if (objFromL6(host, input.objCache, { ...settings, unit, inline, llPath }, objPath)) return { ok: true, unit: undefined, objPath, cache: undefined };
  return pool.run({
    kind: "llvm", unit, inline, llPath, objPath,
    ...settings, cache: workerCache(input), crashDir: crashDirOf(host, input.objCache),
  }, unit.llText.length) as Promise<CodegenReply>;
}

/** Keep at most two waves in flight. Drain every dispatched task even when
 * a later emitter fails, before its caller can remove the work directory. */
async function compileUnitsPooled(input: CodegenInput, pool: CodegenPool, plan: ReturnType<typeof emissionPlan>, archive?: InlineArchive): Promise<CodegenResult> {
  const units: CompiledUnit[] = [];
  const objects: string[] = [];
  const pending: Promise<CodegenReply>[] = [];
  const limit = Math.max(2, pool.capacity * 2);
  const send = (unit: EmittedUnit): void => {
    const { name, root, symbols } = unit;
    units.push(input.discardText ? { name, root, symbols } : unit);
    pending.push(unitThroughPool(input, pool, unit, archive?.select([unit])).catch((e: unknown) => ({
      ok: false as const, stage: "llvm" as const, ice: false, message: e instanceof Error ? e.message : String(e), cache: undefined,
    })));
  };
  const receive = async (): Promise<void> => {
    const r = await pending.shift()!;
    input.objCache?.store.merge(r.cache);
    if (!r.ok) throw new BackendStageError(r.stage, r.ice, r.message);
    objects.push(r.objPath);
  };
  try {
    for (const emit of plan.emitters) {
      if (pending.length >= limit) await receive();
      send(emitting(emit));
    }
    for (const root of emitting(() => plan.roots(units))) {
      if (pending.length >= limit) await receive();
      send(root);
    }
    while (pending.length) await receive();
  } finally {
    await Promise.all(pending);
  }
  return { units, objects };
}

/** Replaces the backing buffer of a segment with SharedArrayBuffer (a cache-hit segment is a plain ArrayBuffer; copied once and shared by the Workers). */
function sharedBackingOf(
  seg: ReadableSeg,
  key: string,
  cache?: Map<string, { readonly seg: ReadableSeg; readonly sab: BuildContextWire["program"] }>,
): BuildContextWire["program"] {
  const cached = cache?.get(key);
  if (cached !== undefined && cached.seg === seg) return cached.sab;
  if (!(seg instanceof TreeSeg)) throw new Error(`the shared task pool needs sealed TreeSeg; the HIR of module ${key} is not one`);
  const sab = sharedBacking(seg.backing(), new Map());
  cache?.set(key, { seg, sab });
  return sab;
}

/** Whole-program context shared by one batch of module tasks (each Worker receives the whole of it only once; see DRIVER_CONTEXT_SHARING in worker-tasks.ts). */
function buildContextWire(fe: BackendInput, manifest: EmissionManifest, pool: CodegenPool, hirSabCache?: CodegenInput["hirSabCache"]): BuildContextWire {
  const hir = new Map<string, BuildContextWire["program"]>();
  for (const [k, seg] of fe.hirModules) hir.set(k, sharedBackingOf(seg, k, hirSabCache));
  return {
    id: pool.newBatchId(),
    program: fe.program.sharedBacking(true),
    hir,
    lang: fe.std?.index.lang,
    lib: fe.std?.index.lib,
    methodValueLang: fe.std?.index.methodValueLang,
    manifest: { triple: manifest.triple, debugInfo: manifest.debugInfo, inspect: manifest.inspect, hot: manifest.hot, fixedProgram: manifest.fixedProgram, layoutHash: manifest.layoutHash, layoutSymbol: manifest.layoutSymbol, abi: manifest.abi, pointerWidth: manifest.pointerWidth, nativeFns: manifest.nativeFns, nativeClasses: manifest.nativeClasses, framePointers: manifest.framePointers, lineTables: manifest.lineTables },
  };
}

/** One task per module (from HIR to .o inside the Worker); replies follow the order of `keys`. */
function moduleTasks(input: CodegenInput, pool: CodegenPool, build: BuildContextWire, keys: readonly string[]): Promise<CodegenReply>[] {
  const { host, frontend: fe } = input;
  const codegen = { ...llvmSettings(input), cache: workerCache(input), crashDir: crashDirOf(host, input.objCache) };
  const lt = input.manifest.lineTables === true;
  // Cost: a module task costs its HIR segment size (emission and LLVM work both grow with it). The unit does not matter; it only orders dispatch.
  const cache = input.objCache;
  const env = cache && !input.keepLl ? moduleEnvironment(build, fe, cache.objVersion, codegen.spec, codegen.pipeline) : undefined;
  return keys.map(async moduleKey => {
    const sourceBytes = lt ? fe.sourceBytes?.get(moduleKey) : undefined;
    const emissionKey = env && moduleKeyOf(build, env, moduleKey, sourceBytes);
    return pool.run({ kind: "module", build, moduleKey, workDir: input.workDir, sourceBytes, emissionKey, ...codegen },
      build.hir.get(moduleKey)!.byteLength * 8) as Promise<CodegenReply>;
  });
}

async function compilePooled(input: CodegenInput, pool: CodegenPool): Promise<CodegenResult> {
  const { frontend: fe, manifest } = input;
  const ctx = emitting(() => devEmitContext(fe, manifest));
  const keys = fe.program.initOrder.filter(k => fe.hirModules.has(k));
  const build = buildContextWire(fe, manifest, pool);
  const fp = manifest.framePointers === true || manifest.lineTables === true;
  const support = emitting(() => emitSupportUnit(ctx.rt, { framePointers: fp }));
  const modules = moduleTasks(input, pool, build, keys);
  const replies = await settled([unitThroughPool(input, pool, support, undefined), ...modules]);
  for (const r of replies) input.objCache?.store.merge(r.cache);
  const firstFailure = (stage: "emit" | "llvm"): void => {
    for (const r of replies) if (!r.ok && r.stage === stage) throw new BackendStageError(stage, r.ice, r.message);
  };
  firstFailure("emit");
  firstFailure("llvm");
  const units: CompiledUnit[] = [support];
  for (let i = 1; i < replies.length; i++) units.push((replies[i] as Extract<CodegenReply, { ok: true }>).unit!);
  const roots = emitting(() => progRootUnit(ctx, manifest, keys, units, { provider: input.intlData, workDir: input.workDir }));
  units.push(...roots);
  const objects = replies.map((r) => (r as Extract<CodegenReply, { ok: true }>).objPath);
  // Root parts enter the pool in parallel and the .o files follow unit order
  const rootReplies = await settled(roots.map((root) => unitThroughPool(input, pool, root, undefined)));
  for (const reply of rootReplies) {
    input.objCache?.store.merge(reply.cache);
    if (!reply.ok) throw new BackendStageError(reply.stage, reply.ice, reply.message);
    objects.push(reply.objPath);
  }
  return { units, objects };
}

/**
 * Background epoch-zero L6 cache refresh for modules edited during `lith watch`:
 * uses the exact same `toolchain`, `manifest` (including `--lib`!), and `objCache` as the foreground build.
 */
export async function refreshDevObjects(
  input: CodegenInput,
  modules: ReadonlySet<string>,
): Promise<CodegenResult> {
  input.host.mkdirp(input.workDir);
  const { frontend: fe, manifest } = input;
  const ctx = devEmitContext(fe, manifest, input.rt);
  const keys = devModuleKeys(ctx).filter((k) => modules.has(k));
  if (keys.length === 0) return { units: [], objects: [] };
  if (input.pool !== undefined) {
    const replies = await settled(moduleTasks(input, input.pool, buildContextWire(fe, manifest, input.pool, input.hirSabCache), keys));
    for (const r of replies) input.objCache?.store.merge(r.cache);
    for (const r of replies) if (!r.ok) throw new BackendStageError(r.stage, r.ice, r.message);
    return {
      units: replies.map((r) => (r as Extract<CodegenReply, { ok: true }>).unit!),
      objects: replies.map((r) => (r as Extract<CodegenReply, { ok: true }>).objPath),
    };
  }
  const units = keys.map((k) => devModuleUnit(ctx, k, manifest.framePointers === true, manifest.lineTables === true));
  return compileSerial(input, units);
}
