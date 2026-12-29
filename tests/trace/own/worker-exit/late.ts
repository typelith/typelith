import { parentPort } from "lith:worker";
parentPort!.postMessage("a");
setInterval(() => {}, 1000);
setTimeout(() => { parentPort!.postMessage("b"); throw new Error("late"); }, 20);
