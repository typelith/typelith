// One of the two Workers of workers-main.ts: a Runnable, then a callback held by Java until the host sends an activation.
import { parentPort, workerData } from "lith:worker";
import { androidTransport } from "../../../bindgen-android/src/index.js";
import { JNI_TABLE } from "../../../bindgen-android/test-support/src/gen/handler.jni.gen.js";
import { Handler, Looper, installTransport } from "../../../bindgen-android/test-support/src/gen/handler.gen.js";
import { JNI_TABLE as appTable } from "../../../app/src/gen/android.jni.gen.js";
import { LapisIntents, installTransport as installApp } from "../../../app/src/gen/android.gen.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

installTransport(androidTransport(JNI_TABLE));
installApp(androidTransport(appTable));
const name = String(workerData);
const handler = Handler.initLooper(Looper.getMainLooper()!);
// Java calls activation listeners in insertion order. B registers only after A has exited,
// so delivery to B witnesses the call to A's outstanding proxy in the same dispatch.
function arm(): void {
  const token = LapisIntents.addActivationListener(args => {
    if (args?.[0] !== "release") return;
    logLine(name + " second");
    LapisIntents.removeActivationListener(token);
    if (name === "b") parentPort!.close();
  });
}
if (name === "a") arm();
parentPort!.on("message", message => {
  if (message === "arm") {
    arm();
    logLine("b armed");
  }
});
handler.postDelayed(() => { logLine(name + " first"); parentPort!.postMessage("first"); }, 0n);
