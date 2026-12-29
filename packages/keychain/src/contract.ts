export interface KeychainOptions {
  /** The namespace of the items. Default: the application's own — its id on Android, its sandbox id or program name on Linux, its
   *  executable's name on Windows. (Earlier versions used "default" on Linux; items stored there are not read.) */
  service?: string;
  accessibility?: "whenUnlocked" | "afterFirstUnlock" | "whenUnlockedThisDeviceOnly" | "afterFirstUnlockThisDeviceOnly";
  interaction?: "deny" | "allow";
}

export type * from "./operations.d.ts";
