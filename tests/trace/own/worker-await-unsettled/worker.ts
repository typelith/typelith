import { parentPort } from "lith:worker";

parentPort!.postMessage("before");
await new Promise<void>(() => {});
parentPort!.postMessage("after");
