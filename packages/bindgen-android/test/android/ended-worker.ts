// The Worker of ended-main.ts. Its listeners are of the three kinds that the packages use: an interface whose caller does not wait, one
// whose caller waits for the program, and a class that is extended.
import { parentPort, workerData } from "lith:worker";
import { application } from "../../../bindgen-android/src/context.js";
import { watch } from "../../../device/src/host/power/android.js";
import { Application, Application_ActivityLifecycleCallbacks } from "../../../nfc/src/gen/android.gen.js";
import { openAccelerometer } from "../../../sensors/src/host/android.js";

parentPort!.on("message", () => {});
switch (String(workerData)) {
  case "lifecycle": {
    const nothing = (): void => {};
    new Application(application().as("android.app.Application")).registerActivityLifecycleCallbacks(Application_ActivityLifecycleCallbacks.implement({
      onActivityCreated: nothing, onActivityStarted: nothing, onActivityResumed: nothing, onActivityPaused: nothing,
      onActivityStopped: nothing, onActivitySaveInstanceState: nothing, onActivityDestroyed: nothing,
    }, 0));
    break;
  }
  case "sensor": {
    const sensor = await openAccelerometer(), sample = { timestampNs: 0n, x: 0, y: 0, z: 0 };
    while (!sensor.readLatest(sample)) await new Promise<void>(resolve => setTimeout(resolve, 20));
    break;
  }
  case "battery":
    await watch()[Symbol.asyncIterator]().next();
    break;
}
parentPort!.postMessage("armed");
