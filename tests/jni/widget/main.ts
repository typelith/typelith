// The application of the widget: asks the home screen to take it.
import { jni } from "lith:ffi";

const application = jni.find("lith.lapis.LapisContext").staticMethod("application", { arguments: [], return: "android.content.Context" })();
const Manager = jni.find("android.appwidget.AppWidgetManager");
const manager = Manager.staticMethod("getInstance", { arguments: ["android.content.Context"], return: "android.appwidget.AppWidgetManager" })(application);
const clock = jni.find("android.content.ComponentName").constructorMethod({ arguments: ["android.content.Context", "java.lang.String"] })(application, "lith.receivers.clock");
const pin = Manager.method("requestPinAppWidget", { arguments: ["android.content.ComponentName", "android.os.Bundle?", "android.app.PendingIntent?"], return: "boolean" });
const asked = pin(manager, clock, null, null);
jni.find("android.util.Log").staticMethod("i", { arguments: ["java.lang.String", "java.lang.String"], return: "int" })("LithE2E", `asked: ${asked}`);
setInterval(() => {}, 60_000);
