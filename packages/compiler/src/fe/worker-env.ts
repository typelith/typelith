// WorkerHandlerEnv ⇄ WorkerEnvWire (fe/host.ts): the only encoding of the module compile environment across Workers. The session calls toWire before dispatching to the pool,
// and the Worker side (the "fe" task of the driver task pool in driver/workers/worker-tasks.ts, or a concurrent pool in tests) calls fromWire and then executeWorkerModulePayload.
// Things that cannot cross: function-valued options (t4Helpers, t5Options) are an ICE, not silently dropped; the in-process ProgramIndex (program) is not sent, the Worker restores it
// from payload.programBacking (once per batch); the macro runner belongs to the pool, only whether it is Noop is sent (see WorkerEnvWire in host.ts).

import { NoopMacroRunner, type WorkerEnvWire } from "./host.ts";
import { StdIndex } from "./assemble/stdlib.ts";
import type { WorkerHandlerEnv } from "./worker/compile-module.ts";

export function workerEnvToWire(env: WorkerHandlerEnv): WorkerEnvWire {
  if (env.t4Helpers !== undefined || env.t5Options !== undefined) {
    throw new Error("[ICE] t4Helpers / t5Options carry functions and cannot be sent to a worker pool; use the in-process InlineSerialWorkerPool");
  }
  return {
    macroRunner: env.macros === undefined || env.macros instanceof NoopMacroRunner ? "noop" : "host",
    macroRegistry: env.macroRegistry && [...env.macroRegistry],
    importTriggers: env.importTriggers && [...env.importTriggers],
    maxMacroDepth: env.maxMacroDepth,
    platformConsts: env.platformConsts,
    stdBind: env.stdBind && { libModules: [...env.stdBind.libModules], index: env.stdBind.index.toWire() },
    libModules: env.libModules && [...env.libModules],
    sharedHir: env.sharedHir,
  };
}

/** `macros`: typed macro runner on the pool side (default Noop). */
export function workerEnvFromWire(w: WorkerEnvWire, macros?: WorkerHandlerEnv["macros"]): WorkerHandlerEnv {
  return {
    macros,
    macroRegistry: w.macroRegistry && new Set(w.macroRegistry),
    importTriggers: w.importTriggers && new Set(w.importTriggers),
    maxMacroDepth: w.maxMacroDepth,
    platformConsts: w.platformConsts,
    stdBind: w.stdBind && { libModules: new Set(w.stdBind.libModules), index: StdIndex.fromWire(w.stdBind.index) },
    libModules: w.libModules && new Set(w.libModules),
    sharedHir: w.sharedHir,
  };
}
