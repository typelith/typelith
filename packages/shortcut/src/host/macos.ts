// macOS shortcuts:
// - scope "app" (default): window-local shortcuts via Lapis's narrow internal window-key hook (./app.ts -> @lapisui/core/window-runtime).
// - scope "global": not implemented yet -> NOT_IMPLEMENTED.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { registerAppShortcut } from "./app.js";

export const registerShortcut: typeof Contract.registerShortcut = async (accelerator, handler, options) => {
  const scope = options?.scope ?? "app";
  if (scope === "app") return registerAppShortcut(accelerator, handler, options);
  if (scope !== "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", `unknown shortcut scope "${String(scope)}"`);
  }
  throw new PlatformError("NOT_IMPLEMENTED", `scope "global" is not implemented on macOS`);
};
