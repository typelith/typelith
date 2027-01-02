// What only Android has: its main thread, services of the system, and a receiver that is a class extended in TypeScript.
import { jni } from "lith:ffi";
import { application, log } from "./android-log.js";

const Context = jni.find("android.content.Context"), Looper = jni.find("android.os.Looper");
const getSystemService = Context.method("getSystemService", { arguments: ["java.lang.String"], return: "java.lang.Object?" });
const ofThisThread = { arguments: [], return: "android.os.Looper?" } as const;

log(`a service: the screen is ${jni.find("android.os.PowerManager").method("isInteractive", { arguments: [], return: "boolean" })(getSystemService(application, "power")!.as("android.os.PowerManager")) ? "on" : "off"}`);
const sensors = getSystemService(application, "sensor")!.as("android.hardware.SensorManager");
const list = jni.find("android.hardware.SensorManager").method("getSensorList", { arguments: ["int"], return: "java.util.List" })(sensors, -1);
log(`another one: ${jni.find("java.util.List").method("size", { arguments: [], return: "int" })(list) > 0 ? "it has sensors" : "no sensors"}`);

const main = Looper.staticMethod("getMainLooper", { arguments: [], return: "android.os.Looper" })();
const here = Looper.staticMethod("myLooper", ofThisThread)(), there = await Looper.staticMethod("myLooper", { ...ofThisThread, thread: "main" })();
log(`the thread of the program: ${here === null}, thread: "main": ${there !== null && there.isSame(main)}`);

// A class that extends an abstract one of Android. Android calls it on its main thread, and the program answers on its own.
const Intent = jni.find("android.content.Intent"), newIntent = Intent.constructorMethod({ arguments: ["java.lang.String"] });
const putExtra = Intent.method("putExtra", { arguments: ["java.lang.String", "java.lang.String"], return: "android.content.Intent" });
const getStringExtra = Intent.method("getStringExtra", { arguments: ["java.lang.String"], return: "java.lang.String?" });
const setPackage = Intent.method("setPackage", { arguments: ["java.lang.String"], return: "android.content.Intent" });
const received = Promise.withResolvers<string>();
using Receiver = jni.find("android.content.BroadcastReceiver").extend({
  arguments: [],
  methods: {
    onReceive: {
      arguments: ["android.content.Context", "android.content.Intent"], return: "void",
      call(self, context, intent) { received.resolve(`${getStringExtra(intent, "text")} in ${self.className.replace(/_.*/, "_…")}`); },
    },
  },
});
Receiver.ref(); // the program waits for the call
using receiver = Receiver.create();
const NOT_EXPORTED = 4;
Context.method("registerReceiver", { arguments: ["android.content.BroadcastReceiver", "android.content.IntentFilter", "int"], return: "android.content.Intent?" })(
  application, receiver, jni.find("android.content.IntentFilter").constructorMethod({ arguments: ["java.lang.String"] })("dev.typelith.PING"), NOT_EXPORTED);
const packageName = Context.method("getPackageName", { arguments: [], return: "java.lang.String" })(application);
Context.method("sendBroadcast", { arguments: ["android.content.Intent"], return: "void" })(application, setPackage(putExtra(newIntent("dev.typelith.PING"), "text", "ping"), packageName));
log(`a receiver: ${await received.promise}`);

// What a call costs, without functions for Java it would be less.
const max = jni.find("java.lang.Math").staticMethod("max", { arguments: ["int", "int"], return: "int" });
for (let i = 0; i < 20_000; i++) max(i, 1);
const before = performance.now();
for (let i = 0; i < 100_000; i++) max(i, 1);
log(`time ${Math.round((performance.now() - before) * 10)} ns for a call`);
log("end");
