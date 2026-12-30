import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-background.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-background.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const backgroundApplicationContext = androidApplication(ensure, () => LapisContext.application());
