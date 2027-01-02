// ../android.test.mjs: the program has a recording when a Worker makes its first one.
import { Worker } from "lith:worker";
import { record } from "@lapisui/audio/record";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const recorder = await record({ mimeType: "audio/mp4" });
  await new Promise<void>(resolve => setTimeout(resolve, 900));
  const mine = await recorder.stop();
  const worker = new Worker(new URL("./recordings-worker.ts", import.meta.url));
  await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
  let read = 0;
  for await (const chunk of await mine.openStream()) read += chunk.byteLength;
  logLine("kept " + JSON.stringify({ size: mine.size, read }));
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
