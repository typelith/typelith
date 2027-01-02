// Maps `jni.JavaException` (of `lith:ffi`) to `PlatformError`, strictly by Java class (never by message text).
import { jni } from "lith:ffi";
import { PlatformError, type PlatformErrorCode } from "@typelith/bindgen-runtime/transport";

const DEFAULT_CODES: Readonly<Record<string, PlatformErrorCode>> = {
  "java.lang.SecurityException": "PERMISSION_DENIED",
  "java.lang.ClassNotFoundException": "UNSUPPORTED_OS",
  "java.lang.NoClassDefFoundError": "UNSUPPORTED_OS",
  "java.lang.NoSuchMethodError": "UNSUPPORTED_OS",
  "java.lang.NoSuchFieldError": "UNSUPPORTED_OS",
};

const isInstance = jni.find("java.lang.Class").method("isInstance", { arguments: ["java.lang.Object?"], return: "boolean" });
const classCache = new Map<string, jni.Instance<"java.lang.Class"> | null>();

function javaClass(name: string): jni.Instance<"java.lang.Class"> | null {
  const cached = classCache.get(name);
  if (cached !== undefined) return cached;
  try {
    const cls = jni.find(name).toObject();
    classCache.set(name, cls);
    return cls;
  } catch {
    // A class absent on an older API level cannot be the superclass of a thrown exception.
    classCache.set(name, null);
    return null;
  }
}

function matchSubclass(object: jni.JavaObject<"java.lang.Throwable" | "java.lang.Object">, table: Readonly<Record<string, PlatformErrorCode>>): PlatformErrorCode | undefined {
  for (const name of Object.keys(table)) {
    const cls = javaClass(name);
    if (cls !== null && isInstance(cls, object)) return table[name];
  }
  return undefined;
}

/** The Java exception class name a failure carries, or null when it is not a `JavaException`. */
export function javaErrorName(error: unknown): string | null {
  return error instanceof jni.JavaException ? error.name : null;
}

/** Maps a `jni.JavaException` (including Java subclasses when backed by a live VM object) to `PlatformError`. */
export function javaError(error: unknown, names?: Readonly<Record<string, PlatformErrorCode>>): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof jni.JavaException) {
    const direct = names?.[error.name] ?? DEFAULT_CODES[error.name];
    if (direct !== undefined) return new PlatformError(direct, error);
    if (error.object !== undefined) {
      const sub = (names !== undefined ? matchSubclass(error.object, names) : undefined) ?? matchSubclass(error.object, DEFAULT_CODES);
      if (sub !== undefined) return new PlatformError(sub, error);
    }
  }
  return new PlatformError("INTERNAL", error);
}

/** Runs `fn`, mapping any thrown `jni.JavaException` through `javaError` while letting non-Java errors pass through. */
export function javaCall<T>(fn: () => T, names?: Readonly<Record<string, PlatformErrorCode>>): T {
  try { return fn(); } catch (error) { throw error instanceof jni.JavaException ? javaError(error, names) : error; }
}

/** Runs async `fn`, mapping any thrown `jni.JavaException` through `javaError` while letting non-Java errors pass through. */
export async function javaCallAsync<T>(fn: () => Promise<T>, names?: Readonly<Record<string, PlatformErrorCode>>): Promise<T> {
  try { return await fn(); } catch (error) { throw error instanceof jni.JavaException ? javaError(error, names) : error; }
}
