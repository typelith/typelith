import type { KeychainOptions } from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

/** Signing may ask for access to an item, but the vault must already be unlocked. */
export type Interaction = "deny" | "allow" | "requireUnlocked";

/** A desktop vault can stay open when the screen locks. Check before asking for any interaction. */
export function checkItem(account: string, opts?: KeychainOptions): void {
  if (account === "") throw new PlatformError("UNSUPPORTED_OPTION", "keychain: the account must not be empty");
  if (opts?.accessibility === "whenUnlocked" || opts?.accessibility === "whenUnlockedThisDeviceOnly")
    throw new PlatformError("UNSUPPORTED_OPTION", "the keychain does not lock with the screen");
}
