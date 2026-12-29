// A Worker ends too when only AbortSignal.timeout is pending in it, and gets the abort while it has something else to do.
import { Worker } from "lith:worker";

const run = (label: string): Promise<void> => new Promise((done) => {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: label });
  w.on("message", (m: unknown) => console.log(label, m));
  w.on("exit", (code: unknown) => { console.log(label, "exit", code); done(); });
});
await run("alone");
await run("beside");
