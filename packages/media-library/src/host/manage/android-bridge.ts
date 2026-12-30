import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../../gen/android-manage.jni.gen.js";
import { LapisContext, installTransport } from "../../gen/android-manage.gen.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
export const manageApplicationContext = androidApplication(ensure, () => LapisContext.application());
