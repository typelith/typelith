// Shared Android process handles and Activity hooks over `jni` of `lith:ffi`:
// application Context, foreground Activity, system services, runtime permissions, and Activity results.
import { jni } from "lith:ffi";
import { PlatformError, type PlatformErrorCode } from "@typelith/bindgen-runtime/transport";
import { javaError } from "./errors.js";

const LapisContext = jni.find("lith.lapis.LapisContext");
const getApplication = LapisContext.staticMethod("application", { arguments: [], return: "android.content.Context?" });
const getActivity = LapisContext.staticMethod("activity", { arguments: [], return: "android.app.Activity?" });

const Context = jni.find("android.content.Context");
const getSystemService = Context.method("getSystemService", { arguments: ["java.lang.String"], return: "java.lang.Object?" });
const checkSelfPermission = Context.method("checkSelfPermission", { arguments: ["java.lang.String"], return: "int" });

const LapisHost = jni.find("lith.lapis.LapisHost");
const startPermissions = LapisHost.staticMethod("requestRuntimePermissions", {
  arguments: ["java.lang.String[]", "lith.lapis.LapisHost$PermissionResultCallback"], return: "boolean",
});
const wasPermissionAsked = LapisHost.staticMethod("permissionAsked", { arguments: ["java.lang.String"], return: "boolean" });
const startActivityResult = LapisHost.staticMethod("launchIntentForResult", {
  arguments: ["android.content.Intent", "lith.lapis.LapisHost$ActivityResultCallback"], return: "boolean",
});
const startSenderResult = LapisHost.staticMethod("launchSenderForResult", {
  arguments: ["android.content.IntentSender", "lith.lapis.LapisHost$ActivityResultCallback"], return: "boolean",
});
const PermissionResultCallback = jni.find("lith.lapis.LapisHost$PermissionResultCallback");
const ActivityResultCallback = jni.find("lith.lapis.LapisHost$ActivityResultCallback");

let cachedApp: jni.Instance<"android.content.Context"> | undefined;
let cachedAndroidApp: jni.Instance<"android.app.Application"> | undefined;

/** The process-wide application Context (one cached global ref for the process lifetime; never close it). */
export function application(): jni.Instance<"android.content.Context"> {
  if (cachedApp !== undefined) return cachedApp;
  if (!jni.running()) throw new PlatformError("UNSUPPORTED_OS", "no Java VM in this process");
  let app: jni.Instance<"android.content.Context"> | null;
  try {
    app = getApplication();
  } catch (error) {
    throw javaError(error);
  }
  if (app === null) throw new PlatformError("UNSUPPORTED_OS", "no Android application Context (the program was not started by lith.lapis.LapisApplication)");
  cachedApp = app;
  return app;
}

/** The current foreground LapisActivity, or null when none is alive. Caller must close the returned object. */
export function activity(): jni.Instance<"android.app.Activity"> | null {
  if (!jni.running()) return null;
  try {
    return getActivity();
  } catch (error) {
    throw javaError(error);
  }
}

/** The application as what Activity lifecycle callbacks are registered with. Never close it. */
export function androidApp(): jni.Instance<"android.app.Application"> {
  return cachedAndroidApp ??= application().as("android.app.Application");
}

// What only the packages with a window need is found inside the functions: at the top of the file every program would have it.

/** Whether `object` is the window of the application, and no Activity of a library. */
export function isLapisActivity(object: jni.JavaObject | null): boolean {
  using lapis = jni.find("lith.lapis.LapisActivity").toObject();
  return jni.find("java.lang.Class").method("isInstance", { arguments: ["java.lang.Object?"], return: "boolean" })(lapis, object);
}

/** Whether the window `activity` is in the foreground. Another Activity counts as one that is. */
export function lapisActivityResumed(activity: jni.JavaObject): boolean {
  return !isLapisActivity(activity) || jni.find("lith.lapis.LapisActivity").field("resumed", "boolean").get(activity.as("lith.lapis.LapisActivity"));
}

/** The path of a new file in the cache directory. The next process that asks for `prefix` deletes what this one left. */
export function temporaryFile(prefix: string, suffix: string): string {
  try {
    application();
    return LapisHost.staticMethod("temporaryFile", { arguments: ["java.lang.String", "java.lang.String"], return: "java.lang.String" })(prefix, suffix);
  } catch (error) {
    throw javaError(error);
  }
}

/** Looks up a system service on `application()`, or null if absent. Caller narrows with `.as(...)` and closes it. */
export function systemService(name: string): jni.Instance<"java.lang.Object"> | null {
  try {
    return getSystemService(application(), name);
  } catch (error) {
    throw javaError(error);
  }
}

/** True when `permission` is currently granted to this application. */
export function hasPermission(permission: string): boolean {
  try {
    return checkSelfPermission(application(), permission) === 0;
  } catch (error) {
    throw javaError(error);
  }
}

/** True when the user has already answered a runtime permission request for `permission`. */
export function permissionAsked(permission: string): boolean {
  try {
    application();
    return wasPermissionAsked(permission);
  } catch (error) {
    throw javaError(error);
  }
}

/** Requests runtime permissions on the foreground Activity; rejects with INTERNAL when no Activity is alive. */
export async function requestPermissions(names: readonly string[], action: string): Promise<void> {
  const done = Promise.withResolvers<void>();
  using callback = PermissionResultCallback.implement({
    onResult: {
      arguments: ["java.lang.String[]?", "int[]?"], return: "void", timeout: 0,
      call() { done.resolve(); },
    },
  }).ref();
  let started: boolean;
  try {
    started = startPermissions([...names], callback);
  } catch (error) {
    throw javaError(error);
  }
  if (!started) throw new PlatformError("INTERNAL", "no foreground Activity to " + action);
  await done.promise;
}

/** Asks for any runtime permissions in `names` not yet granted; rejects with PERMISSION_DENIED unless all are granted. */
export async function ensurePermissions(names: readonly string[], action: string): Promise<void> {
  const missing = (): string | undefined => names.find(name => !hasPermission(name));
  if (missing() === undefined) return;
  await requestPermissions(names, action);
  const denied = missing();
  if (denied !== undefined) throw new PlatformError("PERMISSION_DENIED", `the user did not grant ${denied}, needed to ${action}`);
}

export interface ActivityResult {
  readonly resultCode: number;
  /** Result Intent, if any. Caller owns this handle and must close it. */
  readonly data: jni.Instance<"android.content.Intent"> | null;
}

async function awaitActivityResult(
  start: (cb: jni.Implementation<"lith.lapis.LapisHost$ActivityResultCallback">) => boolean,
  action: string,
  errorCode: PlatformErrorCode = "INTERNAL",
): Promise<ActivityResult> {
  const done = Promise.withResolvers<ActivityResult>();
  using callback = ActivityResultCallback.implement({
    onResult: {
      arguments: ["int", "android.content.Intent?", "java.lang.String?"], return: "void", timeout: 0,
      call(resultCode, data, error) {
        if (error !== null && error !== "") {
          data?.close();
          done.reject(new PlatformError(errorCode, error));
        } else {
          done.resolve({ resultCode, data });
        }
      },
    },
  }).ref();
  let started: boolean;
  try {
    started = start(callback);
  } catch (error) {
    throw javaError(error);
  }
  if (!started) throw new PlatformError("INTERNAL", "no foreground Activity to " + action);
  return await done.promise;
}

/** Launches an Activity for result on the foreground LapisActivity; rejects with INTERNAL if no Activity is alive, or `errorCode` if launch fails. */
export function launchActivityForResult(
  intent: jni.JavaObject<"android.content.Intent">,
  action: string,
  errorCode: PlatformErrorCode = "INTERNAL",
): Promise<ActivityResult> {
  return awaitActivityResult(cb => startActivityResult(intent, cb), action, errorCode);
}

/** Launches an IntentSender for result on the foreground LapisActivity; rejects with INTERNAL if no Activity is alive or launch fails. */
export function launchSenderForResult(sender: jni.JavaObject<"android.content.IntentSender">, action: string): Promise<ActivityResult> {
  return awaitActivityResult(cb => startSenderResult(sender, cb), action);
}
