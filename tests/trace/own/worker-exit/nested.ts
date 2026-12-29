import { Worker, parentPort } from "lith:worker";
const w = new Worker(new URL("./plain.ts", import.meta.url));
w.on("exit", (code: unknown) => { parentPort!.postMessage("inner exit " + String(code)); });
