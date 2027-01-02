// Windows (@lapisui/biometrics): Windows Hello via WinRT Windows.Security.Credentials.UI.UserConsentVerifier
//, projected from Windows.Security.winmd into ../gen/windows.gen.ts via `lith bindgen winmd`.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { winrtTransport } from "@typelith/bindgen-windows";
import * as TABLE from "../gen/windows.winrt.gen.js";
import {
  UserConsentVerifier, installTransport,
} from "../gen/windows.gen.js";

installTransport(winrtTransport(TABLE));

function wrapError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError("INTERNAL", err);
}

export async function status(): Promise<Contract.BiometricStatus> {
  try {
    const avail = await UserConsentVerifier.checkAvailabilityAsync();
    switch (avail.kind) {
      case "available": return "available";
      case "notConfiguredForUser": return "not-enrolled";
      case "deviceNotPresent":
      case "disabledByPolicy":
      case "deviceBusy":
      case "unrecognized": return "unavailable";
    }
  } catch (err) {
    throw wrapError(err);
  }
}
status satisfies typeof Contract.status;

export async function authenticate(options: Contract.Challenge): Promise<boolean | null> {
  if (!options.reason) throw new PlatformError("UNSUPPORTED_OPTION", new Error("authenticate requires a non-empty reason"));
  if (options.policy === "biometric-or-companion") {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("Windows Hello does not expose a companion-watch policy"));
  }
  try {
    const avail = await UserConsentVerifier.checkAvailabilityAsync();
    if (avail.kind === "deviceNotPresent" || avail.kind === "notConfiguredForUser") {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello status: " + avail.kind));
    }
    if (avail.kind === "disabledByPolicy") {
      throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
    }
    const result = await UserConsentVerifier.requestVerificationAsync(options.reason);
    switch (result.kind) {
      case "verified": return true;
      case "canceled": return null;
      case "retriesExhausted": throw new PlatformError("LOCKED", new Error("Windows Hello verification: retriesExhausted"));
      case "deviceNotPresent":
      case "notConfiguredForUser":
        throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello verification: " + result.kind));
      case "disabledByPolicy":
        throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
      case "deviceBusy":
      case "unrecognized":
        return false;
    }
  } catch (err) {
    throw wrapError(err);
  }
}
authenticate satisfies typeof Contract.authenticate;
