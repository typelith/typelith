import { sym } from "../../emit/ir/m5-mangle.ts";
import type { LibItems } from "../../mir/ir/program-view.ts";
import { decodeModule } from "../cache/module.ts";
import type { InlineBitcode } from "../toolchain/liblith.ts";
// @typelith/compiler/driver Worker side of the shared task pool: task protocol and handlers. The host (Node: driver-worker.mjs of
// host-node) only opens libLLVM (shared InitGate), sends and receives messages, and passes each message to the value returned by createDriverTaskHandler.
//   - "llvm": one already emitted unit (support unit, program root, or a module unit after serial emission) → compileUnitCached (writes .ll and runs LLVM on an L6 miss; keepLl writes .ll on a hit too) → write .o;
//   - "fe": front end t2..t6 of one module (fe-pool.ts; the environment is restored from WorkerEnvWire, fe/worker-env.ts);
//   - "tir": one module through the checker of this process (fe/checker), on a host whose compiler has one;
//   - "module": one module from HIR to .o in one go (m1 → m3 default instances → four m4 passes → m5 module unit → .ll → LLVM → .o).
//     The whole-program view is rebuilt once in this Worker from the build context (SharedArrayBuffers of AssembledProgram and module HIR, no copies).
// "llvm" and "module" run the same functions as the serial path (devEmitContext / devModuleUnit of pipeline.ts, compileUnitCached of llvm-task.ts).
// Module emission only reads the whole-program view and its intern tables live in the module's own MirModule, so emitting alone in a Worker is byte-identical to serial emission
// (test/driver-pool.test.mjs compares .ll, .o and the executable).
// A reply carries the tier0 statistics delta and VERIFY mismatches of the task; the main thread merges them into its own Tier0Store (the caller sees the same statistics as serially).

import type { Llvm } from "../codegen/backend.ts";
import { AssembledProgram, LazySegmentMap, ProgramIndex } from "../../fe/assemble/program.ts";
import { type AlignedBuffer8 } from "../../hir/index.ts";
import type { Sha256Hex } from "../../hir/ids.ts";
import type { EmittedUnit } from "../../emit/ir/m5-unit.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import type { WorkerEnvWire } from "../../fe/host.ts";
import { NoopMacroRunner } from "../../fe/host.ts";
import { executeWorkerModulePayload, type WorkerHandlerEnv, type WorkerModuleTaskPayload, type WorkerModuleTaskReply } from "../../fe/worker/compile-module.ts";
import { workerEnvFromWire } from "../../fe/worker-env.ts";
import { Tier0Store, type CacheDelta } from "../cache/store.ts";
import type { DriverHost } from "../host.ts";
import type { TirReply, TirTask } from "../../fe/checker/protocol.ts";
import { compileUnitCached, type MachineSpec } from "../codegen/llvm-task.ts";
import { devEmitContext, devModuleUnit, type CodegenPool, type EmissionContext, type EmissionManifest } from "../pipeline.ts";

/** L6 inside a Worker: it opens its own store from cacheDir (files are keys and writes are atomic, so Workers sharing a cache root need no lock). */
export interface WorkerCacheSpec {
  readonly cacheDir: string;
  readonly verify: boolean;
  readonly objVersion: Sha256Hex;
}

/** Whole-program context of one build (every module task carries the same one; the host's BatchSender sends it once per Worker per batch, batch.ts). */
export interface BuildContextWire {
  readonly id: string;
  readonly program: AlignedBuffer8;
  readonly hir: ReadonlyMap<string, AlignedBuffer8>;
  readonly lang: ReadonlyMap<string, { readonly def: string }> | undefined;
  /** `@lib` table of std (needed for the `@reflect` global of the program root): the serial and pooled EmissionContext have the same shape. */
  readonly lib: LibItems | undefined;
  readonly methodValueLang?: ReadonlyMap<string, { readonly def: string }> | undefined;
  readonly manifest: EmissionManifest;
}

interface CodegenWire {
  readonly emissionKey?: Sha256Hex | undefined;
  readonly inline?: InlineBitcode | undefined;
  readonly spec: MachineSpec;
  readonly pipeline: string;
  readonly cache: WorkerCacheSpec | undefined;
  readonly crashDir: string | undefined;
  readonly keepLl?: boolean | undefined;
}

export type DriverTask =
  | (CodegenWire & { readonly kind: "llvm"; readonly unit: EmittedUnit; readonly llPath: string; readonly objPath: string })
  | (CodegenWire & { readonly kind: "module"; readonly build: BuildContextWire; readonly moduleKey: string; readonly workDir: string; readonly sourceBytes?: Uint8Array | undefined })
  | FeTask | TirTask;

/** Front end t2..t6 of one module (dispatched by fe-pool.ts): tasks of one batch share an envId, and a Worker restores the environment once. */
export interface FeTask {
  readonly kind: "fe";
  readonly envId: string;
  readonly env: WorkerEnvWire;
  readonly payload: WorkerModuleTaskPayload;
}

/** Reply of a front end task: the compile result (diagnostics included) as is; an internal error (ICE) thrown by the handler carries only its message. */
export type FeReply =
  | { readonly kind: "fe"; readonly reply: WorkerModuleTaskReply }
  | { readonly kind: "fe-error"; readonly message: string };

/** Reply of a code generation task ("llvm" / "module"). */
export type CompiledUnit = Pick<EmittedUnit, "name" | "root" | "symbols"> & { readonly llText?: string };
export type CodegenReply =
  | { readonly ok: true; readonly unit: CompiledUnit | undefined; readonly objPath: string; readonly cache: CacheDelta | undefined }
  | { readonly ok: false; readonly stage: "emit" | "llvm"; readonly ice: boolean; readonly message: string; readonly cache: CacheDelta | undefined };

export type DriverReply = CodegenReply | FeReply | TirReply;

export interface DriverWorkerEnv {
  readonly host: DriverHost;
  /** Called only when the first task that needs LLVM ("llvm" / "module") arrives (a front-end-only Worker does not open libLLVM). */
  readonly openLlvm: () => Llvm;
  /** On a host whose compiler has a checker */
  readonly emitTir?: ((task: TirTask) => TirReply) | undefined;
}

const MAX_BUILDS = 2;

export function createDriverTaskHandler(env: DriverWorkerEnv): { handle(task: DriverTask): DriverReply; dispose(): void } {
  // Front end tasks of one batch (same envId) restore the environment and assembly-time index only once (not the whole program table per module)
  let feEnv: { readonly id: string; readonly env: WorkerHandlerEnv } | undefined;
  const fe = (t: FeTask): FeReply => {
    try {
      if (feEnv?.id !== t.envId) {
        feEnv = { id: t.envId, env: { ...workerEnvFromWire(t.env, new NoopMacroRunner()), t5Options: { validateRegExp: env.host.validateRegExp }, program: ProgramIndex.fromBacking(t.payload.programBacking, t.payload.moduleTirBackings) } };
      }
      return { kind: "fe", reply: executeWorkerModulePayload(t.payload, feEnv.env) };
    } catch (e) {
      return { kind: "fe-error", message: errorText(e) };
    }
  };
  const { host } = env;
  let opened: Llvm | undefined;
  const llvmOf = (): Llvm => (opened ??= env.openLlvm());
  const stores = new Map<string, Tier0Store>();
  const builds = new Map<string, EmissionContext>();

  const storeFor = (c: WorkerCacheSpec): Tier0Store => {
    const key = `${c.verify ? 1 : 0}${c.cacheDir}`;
    let s = stores.get(key);
    if (s === undefined) {
      s = new Tier0Store(host, c.cacheDir, c.verify, Number(host.env("LITH_CACHE_MAX_GB")));
      stores.set(key, s);
    }
    return s;
  };
  const contextFor = (b: BuildContextWire): EmissionContext => {
    let ctx = builds.get(b.id);
    if (ctx === undefined) {
      const segs = new LazySegmentMap(b.hir);
      ctx = devEmitContext({ program: AssembledProgram.fromBacking(b.program), hirModules: segs, std: b.lang && { index: { lang: b.lang, lib: b.lib, methodValueLang: b.methodValueLang } } }, b.manifest);
      if (builds.size >= MAX_BUILDS) builds.delete(builds.keys().next().value!);
      builds.set(b.id, ctx);
    }
    return ctx;
  };

  // compileUnitCached writes .ll only on an L6 miss (or with keepLl); LLVM is opened only on a miss (a Worker whose units all hit does not dlopen libLLVM)
  const codegen = (t: CodegenWire, unit: EmittedUnit, llPath: string, objPath: string, store: Tier0Store | undefined): void => {
    const cache = store !== undefined && t.cache !== undefined ? { store, objVersion: t.cache.objVersion } : undefined;
    host.writeFile(objPath, compileUnitCached(host, cache, llvmOf, { unit, spec: t.spec, pipeline: t.pipeline, llPath, crashDir: t.crashDir, keepLl: t.keepLl, inline: t.inline,
      ...(t.emissionKey && !unit.root ? { emission: { key: t.emissionKey, symbols: unit.symbols } } : {}),
    }));
  };

  return {
    handle(task: DriverTask): DriverReply {
      if (task.kind === "fe") return fe(task);
      if (task.kind === "tir") return env.emitTir?.(task) ?? { kind: "tir-error", message: "this compiler has no checker" };
      const store = task.cache !== undefined ? storeFor(task.cache) : undefined;
      const delta = store?.snapshot() ?? (() => undefined);
      let unit: EmittedUnit;
      let llPath: string;
      let objPath: string;
      if (task.kind === "llvm") {
        unit = task.unit;
        llPath = task.llPath;
        objPath = task.objPath;
      } else {
        if (task.emissionKey && store && !store.verify && !task.keepLl) {
          const hit = store.getWith("emit", task.emissionKey, decodeModule);
          if (hit && hit.symbols.unit === sym.moduleUnit(task.moduleKey)) {
            const object = store.peek("obj", hit.obj);
            if (object) {
              const name = hit.symbols.unit;
              objPath = host.join(task.workDir, name + ".o");
              host.writeFile(objPath, object);
              return { ok: true, unit: { name, root: false, symbols: hit.symbols }, objPath, cache: delta() };
            }
          }
        }
        try {
          unit = devModuleUnit(contextFor(task.build), task.moduleKey, task.build.manifest.framePointers === true, task.build.manifest.lineTables === true, task.sourceBytes);
        } catch (e) {
          return { ok: false, stage: "emit", ice: e instanceof MirIce, message: errorText(e), cache: delta() };
        }
        llPath = host.join(task.workDir, `${unit.name}.ll`);
        objPath = host.join(task.workDir, `${unit.name}.o`);
      }
      try {
        codegen(task, unit, llPath, objPath, store);
      } catch (e) {
        return { ok: false, stage: "llvm", ice: false, message: errorText(e), cache: delta() };
      }
      return { ok: true, unit: task.kind === "module" ? { name: unit.name, root: unit.root, symbols: unit.symbols } : undefined, objPath, cache: delta() };
    },
    dispose(): void {
      builds.clear();
      feEnv = undefined;
      opened?.close();
      opened = undefined;
    },
  };
}

/**
 * The calling thread as the pool of a dev build with one job: the same tasks, so that it looks a module up by its HIR before
 * it emits it, as the Workers do, and an unchanged program is not emitted again only to find its objects.
 */
export function inlinePool(host: DriverHost, llvm: Llvm): CodegenPool {
  // the caller owns llvm: the handler is never disposed
  const handler = createDriverTaskHandler({ host, openLlvm: () => llvm });
  return {
    capacity: 1,
    newBatchId(): string { return "inline"; },
    run(task: DriverTask): Promise<DriverReply> { return Promise.resolve(handler.handle(task)); },
  };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
