// The first module of the programs for Android: what they print goes to a file of the application, and from there to the log of the system
// with `flush`, under the tag LithE2E that packages/bindgen-android/test-support/e2e.mjs reads.
import { dlopen, jni } from "lith:ffi";
import { readFileSync } from "lith:fs";

const Context = jni.find("android.content.Context");
export const application = jni.find("lith.lapis.LapisContext").staticMethod("application", { arguments: [], return: "android.content.Context" })();
const files = Context.method("getFilesDir", { arguments: [], return: "java.io.File" })(application);
const path = `${files.toString()}/out.txt`;

const libc = dlopen("libc.so", {
  open: { arguments: ["string", "int32", "uint32"], return: "int32" },
  dup2: { arguments: ["int32", "int32"], return: "int32" },
}).functions;
const WRITE_CREATE_TRUNCATE = 0o1101;
libc.dup2(libc.open(path, WRITE_CREATE_TRUNCATE, 0o600), 1);

const info = jni.find("android.util.Log").staticMethod("i", { arguments: ["java.lang.String", "java.lang.String"], return: "int" });
export const log = (text: string): void => { info("LithE2E", text); };
export function flush(): void {
  for (const line of readFileSync(path, "utf8").trimEnd().split("\n")) log(line);
  log("end");
}
