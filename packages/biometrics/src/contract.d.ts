// WebAuthn verifies a credential, not local biometric presence. Web is unsupported.
// Linux without a fingerprint session reports unavailable, never a privilege prompt.
export type BiometricStatus = "available" | "unavailable" | "not-enrolled" | "locked-out";
/** Windows Hello also accepts the PIN, so "biometric-only" does not exclude it there. Linux shows no prompt: `reason` and `cancelLabel`
 * are not displayed. */
export interface Challenge {
  reason: string;
  policy?: "biometric-only" | "biometric-or-companion" | "biometric-or-credential";
  cancelLabel?: string;
}
export declare function status(): Promise<BiometricStatus>;
/** Returns true only on verification success, false on failure, and null when the user cancels; throws PlatformError("LOCKED") when locked out. */
export declare function authenticate(options: Challenge): Promise<boolean | null>;
