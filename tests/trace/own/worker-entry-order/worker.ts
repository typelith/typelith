import { parentPort } from "lith:worker";
import "./b.js";
parentPort!.postMessage("worker");
