import { adaptDriverWorker } from "../../compiler/src/driver/workers/worker-adapter.ts";
// Native DriverWorker pool. Each lith:worker isolate runs driver-worker.ts and shares
// one process-wide LLVM target-init gate with the main isolate.
import type { WorkerHost } from "../../compiler/src/driver/host.ts";
import type { DriverPool } from "../../compiler/src/driver/pipeline.ts";
import { maxJobs, TaskPool } from "../../compiler/src/driver/workers/scheduler.ts";
import type { DriverReply, DriverTask } from "../../compiler/src/driver/workers/worker-tasks.ts";
import type { TirReply, TirTask, TirThreads } from "../../compiler/src/fe/checker/protocol.ts";
import { Llvm, type InitGate } from "../../llvm/src/index.ts";
import { availableParallelism, env, platform } from "lith:process";
import { Worker } from "lith:worker";
import { createSharedGateBuffer, gateFrom } from "../../llvm/src/init-gate.ts";

export { gateFrom };

let gateBuffer: SharedArrayBuffer | undefined;
let pinnedLlvm: Llvm | undefined;

export function processGateBuffer(): SharedArrayBuffer {
  gateBuffer ??= createSharedGateBuffer();
  return gateBuffer;
}

export function createNativeWorkerHost(): { workers: WorkerHost; gate: InitGate } {
  const buffer = processGateBuffer();
  const gate = gateFrom(buffer);
  // Windows: keep LLVM-C.dll pinned in the main isolate while worker isolates come and go so
  // worker teardown's Drop for Library never drops the DLL refcount to zero mid-process.
  return {
    gate,
    workers: {
      logicalCpus: availableParallelism(),
      spawn(init) {
        if (platform === "win32" && init.libllvm !== undefined && pinnedLlvm === undefined) {
          pinnedLlvm = Llvm.open(init.libllvm, gate);
        }
        return adaptDriverWorker(new Worker(new URL("./driver-worker.ts", import.meta.url), { workerData: { ...init, gate: buffer } }));
      },
    },
  };
}

/** More checkers than this do not make a build faster: each works out for itself the types of the library that its modules use. */
const CHECKERS = 4;

export function checkerThreads(pool: DriverPool): TirThreads {
  return {
    count: Math.min(pool.capacity, CHECKERS),
    newProgramId: () => pool.newBatchId(),
    emit: async (task: TirTask, cost: number): Promise<TirReply> => await pool.run(task, cost) as TirReply,
  };
}

/** Threads for `run`, which only checks; none on one core. */
export async function withCheckerThreads(run: (threads: TirThreads | undefined) => Promise<void>): Promise<void> {
  const { workers } = createNativeWorkerHost(), jobs = maxJobs((name: string) => env[name], workers.logicalCpus);
  const pool: DriverPool | undefined = jobs > 1 ? TaskPool.open<DriverTask, DriverReply>(workers, { libllvm: undefined }, jobs) : undefined;
  try { await run(pool && checkerThreads(pool)); } finally { await pool?.close(); }
}
