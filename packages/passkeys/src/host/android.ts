// Android: @lapisui/passkeys over Android 14+ CredentialManager via LapisCredentials.
import type * as Contract from "../contract.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { LapisCredentials } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { decodeAuthenticationResponse, decodeRegistrationResponse, encodeCreationOptions, encodeRequestOptions } from "./android-map.js";

function toError(code: string | undefined, message: string | undefined): PlatformError {
  const c: PlatformErrorCode = code === "USER_CANCELLED" || code === "UNSUPPORTED_OS" || code === "HARDWARE_UNAVAILABLE"
    || code === "PERMISSION_DENIED" || code === "UNSUPPORTED_OPTION" || code === "CORRUPT" ? code : "INTERNAL";
  return new PlatformError(c, message ?? code);
}

export const isPasskeySupported: typeof Contract.isPasskeySupported = async () => LapisCredentials.isSupported(applicationContext());

export const createPasskey: typeof Contract.createPasskey = async request => {
  const app = applicationContext();
  const requestJson = encodeCreationOptions(request);
  const responseJson = await new Promise<string>((resolve, reject) => {
    LapisCredentials.createPasskey(app, requestJson, (json, errCode, errMsg) => {
      if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
      else if (json === undefined) reject(new PlatformError("CORRUPT", "empty passkey registration response"));
      else resolve(json);
    });
  });
  return decodeRegistrationResponse(responseJson);
};

export const authenticatePasskey: typeof Contract.authenticatePasskey = async request => {
  const app = applicationContext();
  const requestJson = encodeRequestOptions(request);
  const responseJson = await new Promise<string>((resolve, reject) => {
    LapisCredentials.getPasskey(app, requestJson, (json, errCode, errMsg) => {
      if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
      else if (json === undefined) reject(new PlatformError("CORRUPT", "empty passkey authentication response"));
      else resolve(json);
    });
  });
  return decodeAuthenticationResponse(responseJson);
};
