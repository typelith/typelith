export interface KeychainOptions {
  /** Defaults to the application id on Android, sandbox id or program name on Linux,
   *  executable name on Windows and bundle id or executable name on macOS. */
  service?: string;
  /** Desktop stores open at login and accept both afterFirstUnlock options. They cannot enforce
   *  a screen lock and reject both whenUnlocked options with UNSUPPORTED_OPTION.
   *  Android uses an unlocked-device key for whenUnlocked items and excludes all items from backup. */
  accessibility?: "whenUnlocked" | "afterFirstUnlock" | "whenUnlockedThisDeviceOnly" | "afterFirstUnlockThisDeviceOnly";
  /** On macOS, synchronous keychain calls block the program thread during a system prompt, so try "deny" first if the interface must stay responsive. */
  interaction?: "deny" | "allow";
}

export type * from "./operations.d.ts";
