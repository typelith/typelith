// Maps `dbus.DBusError` (of `lith:ffi`) to `PlatformError`.
import { dbus } from "lith:ffi";
import { PlatformError, type PlatformErrorCode } from "@typelith/bindgen-runtime/transport";

/** The D-Bus error name a failure carries, or null when it is not a `DBusError`. */
export function dbusErrorName(error: unknown): string | null {
  return error instanceof dbus.DBusError ? error.name : null;
}

const ABSENT = new Set([
  "org.freedesktop.DBus.Error.ServiceUnknown",
  "org.freedesktop.DBus.Error.NameHasNoOwner",
  "org.freedesktop.DBus.Error.Spawn.ServiceNotFound",
  "org.freedesktop.DBus.Error.Spawn.ExecFailed",
  "org.freedesktop.DBus.Error.Spawn.ChildExited",
  "org.freedesktop.DBus.Error.Spawn.Failed",
  "org.freedesktop.DBus.Error.TimedOut",
  "org.freedesktop.DBus.Error.Timeout",
]);

/** True when the failure says the service is not there (not on the bus and not activatable, or it never answered). */
export function dbusServiceAbsent(error: unknown): boolean {
  const name = dbusErrorName(error);
  return name !== null && ABSENT.has(name);
}

/** The D-Bus error names that mean "no such service / object / bus here". */
const MISSING = new Set([
  "org.freedesktop.DBus.Error.UnknownObject", "org.freedesktop.DBus.Error.UnknownInterface",
  "org.freedesktop.DBus.Error.UnknownMethod", "org.freedesktop.DBus.Error.UnknownProperty",
  "org.freedesktop.DBus.Error.NoServer", "org.freedesktop.DBus.Error.FileNotFound",
]);

/** For `busError` of a package whose service is there when it says "unknown": then it is a fault, and no missing service. */
export const UNKNOWN_IS_FAULT = {
  "org.freedesktop.DBus.Error.UnknownObject": "INTERNAL", "org.freedesktop.DBus.Error.UnknownInterface": "INTERNAL",
  "org.freedesktop.DBus.Error.UnknownMethod": "INTERNAL", "org.freedesktop.DBus.Error.UnknownProperty": "INTERNAL",
} as const;

export function busError(error: unknown, names?: Readonly<Record<string, PlatformErrorCode>>): PlatformError {
  if (error instanceof PlatformError) return error;
  const name = dbusErrorName(error);
  if (name !== null) {
    const mapped = names?.[name];
    if (mapped !== undefined) return new PlatformError(mapped, error);
    if (ABSENT.has(name) || MISSING.has(name)) return new PlatformError("UNSUPPORTED_OS", error);
    if (name === "org.freedesktop.DBus.Error.AccessDenied" || name === "org.freedesktop.DBus.Error.AuthFailed") {
      return new PlatformError("PERMISSION_DENIED", error);
    }
  }
  return new PlatformError("INTERNAL", error);
}

/** Runs `work`, translating any thrown error through `busError`. */
export async function withBusError<T>(work: () => Promise<T>, names?: Readonly<Record<string, PlatformErrorCode>>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw busError(error, names);
  }
}
