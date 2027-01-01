import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../contract.d.ts";
import { loginStatus } from "./macos-map.js";
import { Application, LoginItem } from "./macos-services.js";

export const autostartStatus: typeof Contract.autostartStatus = async () =>
  Application.bundled() ? loginStatus(LoginItem.status().kind) : "unsupported";

export const setAutostart: typeof Contract.setAutostart = async (enabled, opts) => {
  if (opts?.args !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a macOS login item takes no arguments");
  if (!Application.bundled()) return "unsupported";
  const state = LoginItem.status().kind;
  // Registering twice fails. A user who disabled the item must approve it in System Settings.
  if (state === "notFound") return "unsupported";
  if (enabled && state === "notRegistered") LoginItem.register();
  if (!enabled && state !== "notRegistered") await LoginItem.unregister();
  return autostartStatus();
};
