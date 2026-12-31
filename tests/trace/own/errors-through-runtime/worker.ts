import { parentPort, workerData } from "lith:worker";

if (workerData === "uncaught") JSON.parse("{");
for (const text of ["{", "[1,"]) {
  try { JSON.parse(text); } catch (e) { parentPort!.postMessage((e as Error).name + ": " + (e as Error).message); }
}
