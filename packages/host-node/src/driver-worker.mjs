import { serveDriverWorker } from "../../compiler/src/driver/workers/worker-adapter.ts";
// Worker thread entry of the driver's shared task pool (started by driver-pool.mjs): installs the TS loader hooks first (registerHooks applies only to this thread),
// then passes each message to the handler of @typelith/compiler/driver/worker-tasks and replies synchronously. libLLVM is opened only when the first task that needs it arrives
// (sharing the InitGate of the main thread; a front-end-only Worker, as in `lith check`, does not open it and does not require libLLVM).
import "./ts-loader.mjs";
import { parentPort, workerData } from "node:worker_threads";

const { createDriverTaskHandler } = await import("../../compiler/src/driver/workers/worker-tasks.ts");
const { Llvm } = await import("../../llvm/src/index.ts");
const { createNodeDriverHost } = await import("./driver-host.mjs");
const { gateFrom } = await import("./init-gate.mjs");

const handler = createDriverTaskHandler({
  host: createNodeDriverHost(),
  openLlvm() {
    if (workerData.libllvm === undefined) throw new Error("driver worker: this pool was given no libLLVM path (a pool meant for front end tasks received a code generation task)");
    return Llvm.open(workerData.libllvm, gateFrom(workerData.gate));
  },
});
// An undecodable request has no readable id to answer: end this Worker with the cause, which fails the running request.
parentPort.on("messageerror", (error) => { throw error; });
serveDriverWorker(parentPort, handler);
