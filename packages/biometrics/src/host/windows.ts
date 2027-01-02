// Windows (@lapisui/biometrics): Windows Hello via WinRT Windows.Security.Credentials.UI.UserConsentVerifier,
// projected from Windows.Security.winmd into ../gen/windows.gen.ts via `lith bindgen winmd --ffi`.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import {
  UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
} from "../gen/windows.gen.js";

function wrapError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError("INTERNAL", err);
}

export async function status(): Promise<Contract.BiometricStatus> {
  try {
    switch (await UserConsentVerifier.checkAvailabilityAsync()) {
      case UserConsentVerifierAvailability.Available: return "available";
      case UserConsentVerifierAvailability.NotConfiguredForUser: return "not-enrolled";
      default: return "unavailable";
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
    if (avail === UserConsentVerifierAvailability.DeviceNotPresent || avail === UserConsentVerifierAvailability.NotConfiguredForUser) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello status: " + String(avail)));
    }
    if (avail === UserConsentVerifierAvailability.DisabledByPolicy) {
      throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
    }
    const result = await UserConsentVerifier.requestVerificationAsync(options.reason);
    switch (result) {
      case UserConsentVerificationResult.Verified: return true;
      case UserConsentVerificationResult.Canceled: return null;
      case UserConsentVerificationResult.RetriesExhausted: throw new PlatformError("LOCKED", new Error("Windows Hello verification: retries exhausted"));
      case UserConsentVerificationResult.DeviceNotPresent:
      case UserConsentVerificationResult.NotConfiguredForUser:
        throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello verification: " + String(result)));
      case UserConsentVerificationResult.DisabledByPolicy:
        throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
      default:
        return false;
    }
  } catch (err) {
    throw wrapError(err);
  }
}
authenticate satisfies typeof Contract.authenticate;
