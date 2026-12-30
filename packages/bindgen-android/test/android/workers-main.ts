// ../android.test.mjs: two Workers of one application each wait for Java to call them back. The first is terminated with a
// callback outstanding; the second still gets its own, and the first one's, which Java makes anyway, reaches nobody.
import { Worker } from "lith:worker";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const open = (name: string): Worker => new Worker(new URL("./workers-worker.ts", import.meta.url), { workerData: name });
const a = open("a"), b = open("b");
let first = 0;
const count = (m: unknown): void => {
  if (m !== "first") return;
  first++;
  if (first === 2) void a.terminate();
};
a.on("message", count);
b.on("message", count);
a.on("exit", (code: unknown) => { logLine("a exit " + String(code)); b.postMessage("arm"); });
b.on("exit", (code: unknown) => { logLine("b exit " + String(code)); });
