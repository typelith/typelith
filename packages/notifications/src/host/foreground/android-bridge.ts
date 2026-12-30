import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-foreground.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-foreground.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const foregroundApplicationContext = androidApplication(ensure, () => LapisContext.application());
