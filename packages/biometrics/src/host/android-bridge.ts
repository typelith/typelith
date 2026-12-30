import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { LapisContext, installTransport } from "../gen/android.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const applicationContext = androidApplication(ensure, () => LapisContext.application());

export function currentActivity() {
  ensure();
  return LapisContext.activity();
}
