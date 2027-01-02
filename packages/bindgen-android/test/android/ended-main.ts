// ../android.test.mjs: a Worker registers a listener with the system and is terminated. The system calls the listener all the same.
import { readFileSync } from "lith:fs";
import { Worker } from "lith:worker";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const kind = readFileSync("/data/local/tmp/lith-listener", "utf8").trim();
const worker = new Worker(new URL("./ended-worker.ts", import.meta.url), { workerData: kind });
worker.on("message", () => { void worker.terminate(); });
worker.on("error", (e: unknown) => { logLine("error " + String(e)); });
worker.on("exit", () => { logLine("ended " + kind); });
setInterval(() => {}, 1000);
