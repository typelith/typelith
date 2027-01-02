// SPDX-License-Identifier: MIT
// PlatformError and the narrow error/action helpers shared by `@lapisui/core`, `@lapisui/capability-types` and `lith bindgen`.
// This file imports nothing and uses no browser globals so it compiles to standalone `.js` and `.d.ts` for Node, bundlers and `lith`.

export type PlatformErrorCode = "NOT_IMPLEMENTED" | "UNSUPPORTED_OS" | "UNSUPPORTED_OPTION" | "PERMISSION_DENIED" | "PERMISSION_RESTRICTED" |
  "USER_CANCELLED" | "BUNDLE_REQUIRED" | "HARDWARE_UNAVAILABLE" | "ON_DEVICE_UNAVAILABLE" | "LOCKED" | "KEY_INVALIDATED" | "CORRUPT" |
  "TOO_LARGE" | "TIMED_OUT" | "SYSTEM_POLICY" | "INTERNAL";

const CODES: readonly string[] = ["NOT_IMPLEMENTED", "UNSUPPORTED_OS", "UNSUPPORTED_OPTION", "PERMISSION_DENIED", "PERMISSION_RESTRICTED",
  "USER_CANCELLED", "BUNDLE_REQUIRED", "HARDWARE_UNAVAILABLE", "ON_DEVICE_UNAVAILABLE", "LOCKED", "KEY_INVALIDATED", "CORRUPT",
  "TOO_LARGE", "TIMED_OUT", "SYSTEM_POLICY", "INTERNAL"];

/** A media refusal can identify several tracks even when only one was refused. */
export interface UnsupportedMedia {
  reason: "video-codec" | "audio-codec" | "transfer" | "size" | "container";
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  /** For a transfer refusal, request SDR for "pq" or for "hlg" on Android devices unable to supply readable frames. */
  transfer?: "sdr" | "pq" | "hlg";
  width?: number;
  height?: number;
}

export class PlatformError extends Error {
  readonly code: PlatformErrorCode;
  declare unsupportedMedia?: UnsupportedMedia;
  constructor(code: PlatformErrorCode, cause?: unknown) {
    super(typeof cause === "string" ? cause : code, { cause });
    this.name = "PlatformError";
    this.code = code;
  }
  /** The code a native reply carries; an unknown one becomes INTERNAL. */
  static fromWire(code: string, message: string): PlatformError {
    return CODES.includes(code) ? new PlatformError(code as PlatformErrorCode, message) : new PlatformError("INTERNAL", code + ": " + message);
  }
}

export function webError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof Error) {
    switch (error.name) {
      case "AbortError": return new PlatformError("USER_CANCELLED", error);
      case "NotAllowedError": case "SecurityError": return new PlatformError("PERMISSION_DENIED", error);
      case "NotSupportedError": return new PlatformError("UNSUPPORTED_OPTION", error);
      case "QuotaExceededError": return new PlatformError("TOO_LARGE", error);
    }
  }
  return new PlatformError("INTERNAL", error);
}

/** Something the user did outside the application's windows, such as a click on a notice. `Window.prototype.activate` of `@lapisui/core` takes it as
 * the reason to come to the front. `activationToken`: what the desktop gave for this one action; a Linux desktop may give none. */
export interface UserAction { readonly activationToken?: string }
