// The e2e programs of the capability packages report through android.util.Log (tag LithE2E, over `jni` of `lith:ffi`): the test reads
// `adb logcat -s LithE2E:I`. Test support only: no package imports this.
import { Log } from "./src/gen/android.gen.js";

export function logLine(message: string): void {
  Log.i("LithE2E", message);
}
