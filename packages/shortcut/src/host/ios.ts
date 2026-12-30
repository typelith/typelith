import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { registerAppShortcut } from "#shortcut/app";

export const registerShortcut: typeof Contract.registerShortcut = async (accelerator, handler, options) => {
  if ((options?.scope ?? "app") !== "app") throw new PlatformError("UNSUPPORTED_OPTION");
  return registerAppShortcut(accelerator, handler, options);
};
