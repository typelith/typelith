import type * as Contract from "../../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

// Linux has no biometric-gated key store: a Secret Service collection unlocks with the login password, and polkit /
// fprintd prompts are not a hardware key gate. The contract ties /biometric to AndroidKeyStore and the Keychain's access
// control, so the sub-entry is unsupported here rather than silently falling back to the plain keyring.
async function reject(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }

export const getPassword: typeof Contract.getPassword = reject;

export const getBytes: typeof Contract.getBytes = reject;

export const setPassword: typeof Contract.setPassword = reject;

export const setBytes: typeof Contract.setBytes = reject;

export const deleteItem: typeof Contract.deleteItem = reject;
