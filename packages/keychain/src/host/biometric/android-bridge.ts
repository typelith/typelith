import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-biometric.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-biometric.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const bioApplicationContext = androidApplication(ensure, () => LapisContext.application());

export function bioCurrentActivity() {
  ensure();
  return LapisContext.activity();
}
