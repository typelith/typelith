import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-recognize.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-recognize.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const recognizeApplicationContext = androidApplication(ensure, () => LapisContext.application());
