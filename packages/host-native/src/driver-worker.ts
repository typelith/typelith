import { serveDriverWorker } from "../../compiler/src/driver/workers/worker-adapter.ts";
// A persistent native lith:worker using the task protocol of driver/workers/worker-tasks.ts.
import { createDriverTaskHandler } from "../../compiler/src/driver/workers/worker-tasks.ts";
import { handleTirTask } from "../../compiler/src/fe/checker/emit.ts";
import { Llvm } from "../../llvm/src/index.ts";
import { parentPort, workerData } from "lith:worker";
import { createNativeDriverHost } from "./driver-host.ts";
import { gateFrom } from "./worker-pool.ts";

const init = workerData as { readonly libllvm: string | undefined; readonly gate: SharedArrayBuffer };
const handler = createDriverTaskHandler({
  host: createNativeDriverHost(),
  emitTir: handleTirTask,
  openLlvm(): Llvm {
    if (init.libllvm === undefined) throw new Error("front-end-only pool received a codegen task");
    return Llvm.open(init.libllvm, gateFrom(init.gate));
  },
});
serveDriverWorker(parentPort!, handler);
