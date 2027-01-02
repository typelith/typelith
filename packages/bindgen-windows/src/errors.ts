// Maps the errors of `winrt` and `wincom` of `lith:ffi` to `PlatformError`.
import { winrt } from "lith:ffi";
import { PlatformError, type PlatformErrorCode } from "@typelith/bindgen-runtime/transport";

const CODES = new Map<number, PlatformErrorCode>([
  [0x80070005, "PERMISSION_DENIED"], // E_ACCESSDENIED
  [0x80040154, "UNSUPPORTED_OS"], // REGDB_E_CLASSNOTREG: this edition of Windows does not have the class
  [0x800704c7, "USER_CANCELLED"], // ERROR_CANCELLED
]);

export function windowsError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  // the errors of wincom are of this class too
  return new PlatformError((error instanceof winrt.WinrtError ? CODES.get(error.hresult) : undefined) ?? "INTERNAL", error);
}
