// One of the two Workers of workers-main.ts: a Runnable, then a callback held by Java until the host starts the application again.
import { parentPort, workerData } from "lith:worker";
import { Handler, Looper, Runnable } from "../../../bindgen-android/test-support/src/gen/handler.gen.js";
import { LapisIntents, LapisIntents_LaunchListener } from "../../../app/src/gen/android.gen.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const name = String(workerData);
// Java calls launch listeners in insertion order. B registers only after A has exited,
// so delivery to B witnesses the call to A's outstanding proxy in the same dispatch.
function arm(): void {
  const listener = LapisIntents_LaunchListener.implement({
    onLaunch() {
      using intent = LapisIntents.takeNext();
      if (intent === null || LapisIntents.intentArgs(intent)?.[0] !== "release") return;
      logLine(name + " second");
      LapisIntents.removeListener(token);
      listener.close();
      if (name === "b") parentPort!.close();
    },
  }, 0).ref();
  const token = LapisIntents.addLaunchListener(listener);
}
if (name === "a") arm();
parentPort!.on("message", message => {
  if (message === "arm") {
    arm();
    logLine("b armed");
  }
});
using looper = Looper.getMainLooper()!;
using handler = Handler.create(looper);
const first = Runnable.implement({
  run() {
    logLine(name + " first");
    parentPort!.postMessage("first");
    first.close();
  },
}, 0).ref();
handler.postDelayed(first, 0n);
