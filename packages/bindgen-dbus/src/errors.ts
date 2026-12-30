import { DBusRemoteError, PlatformError } from "@typelith/bindgen-runtime/transport";

export const SYSTEM = { kind: "system" } as const;
export const SESSION = { kind: "session" } as const;

// Older standalone projections send a plain Error containing the remote name.
const NAME = /^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+): /;

/** The D-Bus error name a failure carries, or null when it is not a D-Bus error of a generated module. */
export function dbusErrorName(error: unknown): string | null {
  if (error instanceof DBusRemoteError) return error.remoteName;
  if (!(error instanceof Error)) return null;
  const m = NAME.exec(error.message);
  return m === null ? null : m[1]!;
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

const CODES = new Set(["UNSUPPORTED_OS", "UNSUPPORTED_OPTION", "PERMISSION_DENIED", "PERMISSION_RESTRICTED", "USER_CANCELLED", "BUNDLE_REQUIRED",
  "HARDWARE_UNAVAILABLE", "ON_DEVICE_UNAVAILABLE", "LOCKED", "KEY_INVALIDATED", "CORRUPT", "TOO_LARGE", "TIMED_OUT", "SYSTEM_POLICY"]);

/** The platform code (anything but INTERNAL) a generated module's PlatformError carries (an AccessDenied is PERMISSION_DENIED), or null. */
export function platformCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && CODES.has(code) ? code : null;
}

/** The D-Bus error names that mean "no such service / object here". */
const MISSING = new Set([
  "org.freedesktop.DBus.Error.ServiceUnknown", "org.freedesktop.DBus.Error.NameHasNoOwner",
  "org.freedesktop.DBus.Error.UnknownObject", "org.freedesktop.DBus.Error.UnknownInterface",
  "org.freedesktop.DBus.Error.UnknownMethod", "org.freedesktop.DBus.Error.UnknownProperty",
  "org.freedesktop.DBus.Error.NoServer", "org.freedesktop.DBus.Error.FileNotFound",
]);

export function busError(error: unknown): PlatformError {
  const name = dbusErrorName(error);
  if (error instanceof PlatformError && name === null) return error;
  if (name !== null && MISSING.has(name) || platformCode(error) === "UNSUPPORTED_OS") return new PlatformError("UNSUPPORTED_OS", error);
  if (name === "org.freedesktop.DBus.Error.AccessDenied" || platformCode(error) === "PERMISSION_DENIED") return new PlatformError("PERMISSION_DENIED", error);
  return error instanceof PlatformError ? error : new PlatformError("INTERNAL", error);
}
