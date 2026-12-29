import { parentPort } from "lith:worker";
import { log } from "./log.js";
import { describe } from "./wre.js";

log.push("worker");
const out = log.slice();
out.push(describe());
parentPort!.postMessage(out);
