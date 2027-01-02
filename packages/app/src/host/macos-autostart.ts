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

async function get(): Promise<boolean> {
  if (!isBundled()) throw new PlatformError("UNSUPPORTED_OS", "login items require an application bundle");
  using service = mainService();
  return loginStatus(service.status);
}

async function set(enabled: boolean, opts?: { args?: readonly string[] }): Promise<void> {
  if (opts?.args !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a macOS login item takes no arguments");
  if (!isBundled()) throw new PlatformError("UNSUPPORTED_OS", "login items require an application bundle");
  using service = mainService();
  const state = service.status;
  // Registering twice fails.
  if (state === App.SMAppServiceStatusNotFound) throw new PlatformError("UNSUPPORTED_OS", "login item not found in bundle");
  if (enabled && state === App.SMAppServiceStatusRequiresApproval) throw new PlatformError("SYSTEM_POLICY", "the login item waits for the approval of the user in System Settings");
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
}

export const autostart: Contract.Autostart = { get, set };
