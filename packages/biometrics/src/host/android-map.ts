// Pure mapping for @lapisui/biometrics on Android (android.ts; unit-tested without a device).
import type * as Contract from "../contract.d.ts";

// android.hardware.biometrics.BiometricManager constants (API 29)
export const BIOMETRIC_SUCCESS = 0;
export const BIOMETRIC_ERROR_HW_UNAVAILABLE = 1;
export const BIOMETRIC_ERROR_NONE_ENROLLED = 11;
export const BIOMETRIC_ERROR_NO_HARDWARE = 12;

// android.hardware.biometrics.BiometricPrompt error codes (API 29)
export const ERROR_HW_UNAVAILABLE = 1;
export const ERROR_CANCELED = 5;
export const ERROR_LOCKOUT = 7;
export const ERROR_LOCKOUT_PERMANENT = 9;
export const ERROR_USER_CANCELED = 10;
export const ERROR_NO_BIOMETRICS = 11;
export const ERROR_HW_NOT_PRESENT = 12;
export const ERROR_NEGATIVE_BUTTON = 13;

export function statusOf(code: number): Contract.BiometricStatus {
  if (code === BIOMETRIC_SUCCESS) return "available";
  if (code === BIOMETRIC_ERROR_NONE_ENROLLED) return "not-enrolled";
  return "unavailable";
}

export function outcomeOfError(code: number): Contract.BiometricOutcome | "hardware-unavailable" {
  if (code === ERROR_USER_CANCELED || code === ERROR_CANCELED || code === ERROR_NEGATIVE_BUTTON) return "cancelled";
  if (code === ERROR_LOCKOUT || code === ERROR_LOCKOUT_PERMANENT) return "locked-out";
  // 14: BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL, no screen lock to fall back on
  if (code === ERROR_HW_UNAVAILABLE || code === ERROR_HW_NOT_PRESENT || code === ERROR_NO_BIOMETRICS || code === 14) return "hardware-unavailable";
  return "failed";
}
