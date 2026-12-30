import { dbusErrorName } from "@typelith/bindgen-dbus/errors";
// fprintd (net.reactivated.Fprint) → the @lapisui/biometrics contract; no bus, unit-tested.
import type { BiometricOutcome, BiometricStatus } from "../contract.d.ts";

/** The D-Bus error name at the head of a generated-module error message ("net.reactivated.Fprint.Error.NoSuchDevice: …"). */
export function errorName(error: unknown): string {
  return dbusErrorName(error) ?? "";
}

const NONE = new Set([
  "net.reactivated.Fprint.Error.NoSuchDevice", "org.freedesktop.DBus.Error.ServiceUnknown", "org.freedesktop.DBus.Error.NameHasNoOwner",
  "org.freedesktop.DBus.Error.UnknownObject", "org.freedesktop.DBus.Error.NoServer",
]);

/** A failed status query as the status: no fprintd or no device → unavailable; a device without prints → not-enrolled. */
export function statusOfError(error: unknown): BiometricStatus {
  const name = errorName(error);
  if (name === "net.reactivated.Fprint.Error.NoEnrolledPrints") return "not-enrolled";
  // an AccessDenied from polkit is not a question to ask the user here: report the sensor as not usable
  if (NONE.has(name) || name === "net.reactivated.Fprint.Error.PermissionDenied" || name === "org.freedesktop.DBus.Error.AccessDenied") return "unavailable";
  throw error;
}

/**
 * fprintd's VerifyStatus (result, done): the outcome when it is final, undefined while the sensor only asks for another
 * swipe / scan ("verify-retry-scan", "verify-swipe-too-short", "verify-finger-not-centered", "verify-remove-and-retry").
 */
export function outcomeOf(result: string, done: boolean): BiometricOutcome | "error" | undefined {
  switch (result) {
    case "verify-match": return "authenticated";
    case "verify-no-match": return "failed";
    case "verify-disconnected": return "cancelled";
    case "verify-unknown-error": return "error";
    default: return done ? "error" : undefined;
  }
}
