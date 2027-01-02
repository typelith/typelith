// Windows (@lapisui/keychain/biometric): a Windows Hello prompt (WinRT UserConsentVerifier, ../../gen/windows-bio.gen.ts from
// Windows.Security.winmd via `lith bindgen winmd --ffi`) in front of the Credential Manager, under a dedicated `:biometric` service
// namespace. It is a gate of this module only, not hardware protection: the secret is an ordinary credential that any program of the
// same user can read with CredReadW. No key is bound to Windows Hello yet.
import type * as Contract from "../../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { executableName } from "@typelith/bindgen-windows/win32";
import {
  KeyCredentialManager, UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
} from "../../gen/windows-bio.gen.js";
import { checkItem } from "../desktop.js";
import * as base from "../windows.js";

function wrapError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError("INTERNAL", err);
}

function bioOpts(opts?: Contract.KeychainOptions): Contract.KeychainOptions {
  return { ...opts, service: (opts?.service ?? executableName()) + ":biometric" };
}

async function verifyHello(reason: string, opts?: Contract.KeychainOptions): Promise<void> {
  if (opts?.interaction === "deny") {
    throw new PlatformError("PERMISSION_DENIED", new Error("biometric keychain access requires user verification"));
  }
  try {
    const [supported, avail] = await Promise.all([
      KeyCredentialManager.isSupportedAsync(),
      UserConsentVerifier.checkAvailabilityAsync(),
    ]);
    if (!supported && avail !== UserConsentVerifierAvailability.Available) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello is not available (" + String(avail) + ")"));
    }
    if (avail === UserConsentVerifierAvailability.DisabledByPolicy) {
      throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
    }
    if (avail !== UserConsentVerifierAvailability.Available) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello is not enrolled (" + String(avail) + ")"));
    }
    const res = await UserConsentVerifier.requestVerificationAsync(reason);
    if (res === UserConsentVerificationResult.Verified) return;
    if (res === UserConsentVerificationResult.Canceled) throw new PlatformError("USER_CANCELLED");
    if (res === UserConsentVerificationResult.RetriesExhausted) throw new PlatformError("PERMISSION_DENIED", new Error("Windows Hello retries exhausted"));
    if (res === UserConsentVerificationResult.DisabledByPolicy) throw new PlatformError("SYSTEM_POLICY");
    throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello verification failed: " + String(res)));
  } catch (err) {
    throw wrapError(err);
  }
}

export const getPassword: typeof Contract.getPassword = async (account, opts) => {
  checkItem(account, opts);
  await verifyHello("Unlock credential for " + account, opts);
  return base.getPassword(account, bioOpts(opts));
};

export const getBytes: typeof Contract.getBytes = async (account, opts) => {
  checkItem(account, opts);
  await verifyHello("Unlock secret bytes for " + account, opts);
  return base.getBytes(account, bioOpts(opts));
};

export const setPassword: typeof Contract.setPassword = async (account, password, opts) => {
  checkItem(account, opts);
  await verifyHello("Protect credential for " + account, opts);
  return base.setPassword(account, password, bioOpts(opts));
};

export const setBytes: typeof Contract.setBytes = async (account, bytes, opts) => {
  checkItem(account, opts);
  await verifyHello("Protect secret bytes for " + account, opts);
  return base.setBytes(account, bytes, bioOpts(opts));
};

export const remove: typeof Contract.remove = async (account, opts) => {
  checkItem(account, opts);
  await verifyHello("Delete protected credential for " + account, opts);
  return base.remove(account, bioOpts(opts));
};
