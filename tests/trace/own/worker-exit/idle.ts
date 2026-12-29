import { parentPort } from "lith:worker";
parentPort!.postMessage("up");
parentPort!.on("message", () => {});
