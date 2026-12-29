import { parentPort } from "lith:worker";
import { log } from "./log.js";
import { N } from "./barrel.js";

log.push("worker:" + N.v);
parentPort!.postMessage(log.slice());
