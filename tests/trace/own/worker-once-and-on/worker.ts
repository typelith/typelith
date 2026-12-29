import { parentPort } from "lith:worker";

for (const m of [1, 2, 3]) parentPort!.postMessage(m);
