// The initialization order of a Worker entry follows the same rule as the main entry: decided only by the source's module requests (ES InnerModuleEvaluation post-order DFS).
// worker.ts requests wre.ts, which re-exports p.ts and q.ts in turn; p.ts value-imports Q through wre.ts (cycle wre → p → wre), and q.ts value-imports
// P_TAG of p.ts. In Node the Worker's evaluation order is log, p, q, wre, worker (measured with an equivalent node:worker_threads program); p.ts's reference to Q resolves to
// the declaration in q.ts, which is only a definition reachability edge: if it entered the evaluation order, q would be evaluated before p and reading P_TAG would throw ReferenceError.
// The main entry imports neither p nor q: they are evaluated only in the Worker and are absent from the main isolate's order (after the Worker exits the main entry's log still has only log, main).
import { Worker } from "lith:worker";
import { log } from "./log.js";

log.push("main");
console.log("main log", log.join(","));
const w = new Worker(new URL("./worker.ts", import.meta.url));
w.on("message", (m: unknown) => {
  console.log("worker log", (m as string[]).join(","));
});
w.on("exit", (code: unknown) => {
  console.log("exit", code as number);
  console.log("main log", log.join(","));
});
