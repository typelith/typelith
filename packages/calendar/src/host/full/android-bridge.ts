import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-full.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-full.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const fullApplicationContext = androidApplication(ensure, () => LapisContext.application());
