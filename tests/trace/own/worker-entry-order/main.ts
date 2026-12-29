// IC-01: a and b import each other. The program enters the cycle at a, so b runs first and a reads x; the Worker enters it at b, so
// a runs first and its read is too early. Each has its own module state, and the check in a has to stay for the Worker.
import { Worker } from "lith:worker";
import "./a.js";

const w = new Worker(new URL("./worker.ts", import.meta.url));
w.on("message", (m: unknown) => {
  console.log(m as string);
});
w.on("exit", (code: unknown) => {
  console.log("exit", code as number);
});
