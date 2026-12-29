// The e2e programs of the capability packages report through android.util.Log (tag LithE2E, over the real JNI bridge): the test reads
// `adb logcat -s LithE2E:I`. Test support only: no package imports this.
import { androidTransport } from "../src/index.js";
import { JNI_TABLE } from "./src/gen/android.jni.gen.js";
import { Log, installTransport } from "./src/gen/android.gen.js";

let installed = false;

export function logLine(message: string): void {
  if (!installed) {
    installTransport(androidTransport(JNI_TABLE));
    installed = true;
  }
  Log.i("LithE2E", message);
}
