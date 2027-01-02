// macOS shortcuts:
// - scope "app" (default): window-local shortcuts via Lapis's narrow internal window-key hook (./app.ts -> @lapisui/core/window-runtime).
// - scope "global": not implemented yet -> NOT_IMPLEMENTED.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { openAppShortcut } from "./app.js";

export const open: typeof Contract.open = async (accelerator, options) => {
  const scope = options?.scope ?? "app";
  if (scope === "app") return openAppShortcut(accelerator, options);
  if (scope !== "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", `unknown shortcut scope "${String(scope)}"`);
  }
  throw new PlatformError("NOT_IMPLEMENTED", `scope "global" is not implemented on macOS`);
};
