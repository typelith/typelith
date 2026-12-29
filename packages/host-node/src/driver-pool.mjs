import { adaptDriverWorker } from "../../compiler/src/driver/workers/worker-adapter.ts";
// The Node host's WorkerHost for @typelith/compiler/driver: persistent Workers on worker_threads
// (driver-worker.mjs). All libLLVM instances of the process share one InitGate (processGateBuffer: built once by the main thread and passed to every Worker; when the main thread
// opens libLLVM itself it must use processInitGate(), not localInitGate, or it may register targets concurrently with Workers).
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { createSharedGateBuffer, gateFrom } from "./init-gate.mjs";

let gateBuffer;

/** The one gate buffer of this process (main thread). */
export function processGateBuffer() {
  gateBuffer ??= createSharedGateBuffer();
  return gateBuffer;
}

/** Gate for opening libLLVM on the main thread (shared with all driver Workers). */
export function processInitGate() {
  return gateFrom(processGateBuffer());
}

const WORKER_URL = new URL("./driver-worker.mjs", import.meta.url);

export function createNodeWorkerHost() {
  return {
    logicalCpus: availableParallelism(),
    spawn(init) {
      const worker = new Worker(WORKER_URL, { workerData: { ...init, gate: processGateBuffer() } });
      // The request behind an undecodable reply is unknown to the pool: fail the Worker, as for an uncaught error.
      worker.on("messageerror", (error) => worker.emit("error", error));
      return adaptDriverWorker(worker);
    },
  };
}
