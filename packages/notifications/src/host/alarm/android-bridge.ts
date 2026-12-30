import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-alarm.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-alarm.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const alarmApplicationContext = androidApplication(ensure, () => LapisContext.application());
