// A widget on the home screen. Android starts this when the widget has to be drawn, whether the application runs or not: lapis.app.json has
// { "android": { "resources": "res", "receivers": [{ "entry": "clock", "actions": ["android.appwidget.action.APPWIDGET_UPDATE"],
//   "metadata": { "android.appwidget.provider": "@xml/clock" } }] } }
import { jni } from "lith:ffi";

const Context = jni.find("android.content.Context"), Resources = jni.find("android.content.res.Resources"), Intent = jni.find("android.content.Intent");
const getResources = Context.method("getResources", { arguments: [], return: "android.content.res.Resources" });
const getPackageName = Context.method("getPackageName", { arguments: [], return: "java.lang.String" });
const getIdentifier = Resources.method("getIdentifier", { arguments: ["java.lang.String", "java.lang.String", "java.lang.String"], return: "int" });
const getComponent = Intent.method("getComponent", { arguments: [], return: "android.content.ComponentName" });
const RemoteViews = jni.find("android.widget.RemoteViews"), newViews = RemoteViews.constructorMethod({ arguments: ["java.lang.String", "int"] });
const setText = RemoteViews.method("setTextViewText", { arguments: ["int", "java.lang.CharSequence"], return: "void" });
const Manager = jni.find("android.appwidget.AppWidgetManager");
const getInstance = Manager.staticMethod("getInstance", { arguments: ["android.content.Context"], return: "android.appwidget.AppWidgetManager" });
const update = Manager.method("updateAppWidget", { arguments: ["android.content.ComponentName", "android.widget.RemoteViews"], return: "void" });
const info = jni.find("android.util.Log").staticMethod("i", { arguments: ["java.lang.String", "java.lang.String"], return: "int" });

let times = 0;
export default function draw(context: jni.JavaObject<"android.content.Context">, intent: jni.JavaObject<"android.content.Intent">): void {
  const name = getPackageName(context), resources = getResources(context), id = (kind: string, of: string) => getIdentifier(resources, of, kind, name);
  using views = newViews(name, id("layout", "clock"));
  const text = `TypeScript was here ${++times} time${times === 1 ? "" : "s"}`;
  setText(views, id("id", "text"), text);
  update(getInstance(context), getComponent(intent), views);
  info("LithE2E", "widget: " + text);
}
