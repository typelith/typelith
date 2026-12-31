import { workerData } from "lith:worker";

if (workerData === "text") throw "only a text";
throw new TypeError("thrown for " + String(workerData));
