// Nobody listens for "error": what a Worker throws is an uncaught exception of the parent.
import { setUncaughtExceptionCaptureCallback } from "lith:process";
import { Worker } from "lith:worker";

const start = (what: string): Promise<void> => {
  const worker = new Worker(new URL("./throws.ts", import.meta.url), { workerData: what });
  return new Promise<void>(resolve => { worker.on("exit", code => { console.log(what, "exit", code); resolve(); }); });
};
setUncaughtExceptionCaptureCallback(e => { console.log("captured", (e as Error).name, (e as Error).message); });
await start("error");
await start("text");
setUncaughtExceptionCaptureCallback(null);
await start("last");
console.log("not reached");
