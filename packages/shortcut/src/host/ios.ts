import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { openAppShortcut } from "#shortcut/app";

export const open: typeof Contract.open = async (accelerator, options) => {
  if ((options?.scope ?? "app") !== "app") throw new PlatformError("UNSUPPORTED_OPTION");
  return openAppShortcut(accelerator, options);
};
