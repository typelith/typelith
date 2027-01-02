// ../android.test.mjs: a Worker keeps the screen on and is terminated without giving that up.
import { existsSync } from "lith:fs";
import { Worker } from "lith:worker";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const worker = new Worker(new URL("./wake-worker.ts", import.meta.url));
worker.on("error", (e: unknown) => { logLine("error " + String(e)); });
worker.on("exit", () => { logLine("ended"); });
worker.on("message", () => { logLine("held"); });
const seen = setInterval(() => {
  if (!existsSync("/data/local/tmp/lith-wake-seen")) return;
  clearInterval(seen);
  void worker.terminate();
}, 100);
setInterval(() => {}, 1000);
