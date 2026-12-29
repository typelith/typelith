// The Worker entry version: a Worker entry's evaluation order follows the same rule as the main entry (InnerModuleEvaluation post-order DFS of the source module requests).
// worker.ts requests log.ts then barrel.ts; barrel.ts first does `import "./side.js"`, then `import * as N from "./target.js"; export { N }`.
// The order in the Worker on Node 26.12.1 (measured with an equivalent node:worker_threads program): log, side, target, barrel, worker. If the checker registered worker.ts's
// `import { N }` first as a namespace import of target.ts and barrel.ts after it, target would be evaluated before side.
// The main entry imports only log.ts: side / target / barrel are evaluated only in the Worker (after the Worker exits the main entry's log still has only main).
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
