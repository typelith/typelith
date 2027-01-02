import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { isBundled } from "./macos-files.js";
import { loginStatus } from "./macos-map.js";

let loaded = false;
function mainService(): App.SMAppService {
  if (!loaded) { objc.load("ServiceManagement"); loaded = true; }
  return App.SMAppService.mainAppService;
}

export const autostartStatus: typeof Contract.autostartStatus = async () => {
  if (!isBundled()) return "unsupported";
  using service = mainService();
  return loginStatus(service.status);
};

export const setAutostart: typeof Contract.setAutostart = async (enabled, opts) => {
  if (opts?.args !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a macOS login item takes no arguments");
  if (!isBundled()) return "unsupported";
  using service = mainService();
  const state = service.status;
  // Registering twice fails. A user who disabled the item must approve it in System Settings.
  if (state === App.SMAppServiceStatusNotFound) return "unsupported";
  if (enabled && state === App.SMAppServiceStatusNotRegistered) {
    try { service.registerAndReturnError(); } catch (error) { throw objcError(error); }
  }
  if (!enabled && state !== App.SMAppServiceStatusNotRegistered) {
    try {
      await new Promise<void>((resolve, reject) => {
        service.unregisterWithCompletionHandler(error => {
          if (error !== null) reject(error);
          else resolve();
        });
      });
    } catch (error) {
      throw objcError(error);
    }
  }
  return loginStatus(service.status);
};
