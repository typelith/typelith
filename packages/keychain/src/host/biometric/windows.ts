// Windows (@lapisui/keychain/biometric): a Windows Hello prompt (WinRT UserConsentVerifier, ../../gen/windows-bio.gen.ts from
// Windows.Security.winmd) in front of the Credential Manager, under a dedicated `:biometric` service namespace. It is a gate of
// this module only, not hardware protection: the secret is an ordinary credential that any program of the same user can read
// with CredReadW. No key is bound to Windows Hello yet.
import type * as Contract from "../../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { winrtTransport } from "@typelith/bindgen-windows";
import { executableName } from "@typelith/bindgen-windows/win32";
import * as TABLE from "../../gen/windows-bio.winrt.gen.js";
import {
  KeyCredentialManager, UserConsentVerifier, installTransport,
} from "../../gen/windows-bio.gen.js";
import { checkItem } from "../desktop.js";
import * as base from "../windows.js";

installTransport(winrtTransport(TABLE));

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
    if (!supported && avail.kind !== "available") {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello is not available (" + avail.kind + ")"));
    }
    if (avail.kind === "disabledByPolicy") {
      throw new PlatformError("SYSTEM_POLICY", new Error("Windows Hello is disabled by system policy"));
    }
    if (avail.kind !== "available") {
      throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello is not enrolled (" + avail.kind + ")"));
    }
    const res = await UserConsentVerifier.requestVerificationAsync(reason);
    if (res.kind === "verified") return;
    if (res.kind === "canceled") throw new PlatformError("USER_CANCELLED");
    if (res.kind === "retriesExhausted") throw new PlatformError("PERMISSION_DENIED", new Error("Windows Hello retries exhausted"));
    if (res.kind === "disabledByPolicy") throw new PlatformError("SYSTEM_POLICY");
    throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("Windows Hello verification failed: " + res.kind));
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

export const deleteItem: typeof Contract.deleteItem = async (account, opts) => {
  checkItem(account, opts);
  await verifyHello("Delete protected credential for " + account, opts);
  return base.deleteItem(account, bioOpts(opts));
};
