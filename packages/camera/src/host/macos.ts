import { PlatformError } from "@lapisui/capability-types";
import { $readVoid } from "@typelith/bindgen-runtime";
import { MacCamera } from "lith:native:camera";
import type * as Contract from "../contract.d.ts";
import * as AV from "../gen/macos.gen.js";
import { MacSession, result } from "./macos-session.js";
import { permission } from "./macos-values.js";

export { MacSession, result };

// AVMediaTypeVideo is the four-character media code for video.
const VIDEO = "vide";

export const getPermission: typeof Contract.getPermission = async () => {
  return permission(AV.AVCaptureDevice.authorizationStatusForMediaType(VIDEO));
};

export const open: typeof Contract.open = async (options = {}) => {
  // Asking without a usage string terminates the process, even inside a bundle.
  if (!MacCamera.declared()) throw new PlatformError("BUNDLE_REQUIRED", "Info.plist needs NSCameraUsageDescription");
  const state = await getPermission();
  if (state === "denied") throw new PlatformError("PERMISSION_DENIED");
  if (state === "prompt") {
    const granted = await new Promise<boolean>(resolve => {
      AV.AVCaptureDevice.requestAccessForMediaTypeCompletionHandler(VIDEO, resolve);
    });
    if (!granted) throw new PlatformError("PERMISSION_DENIED");
  }
  const camera = new MacCamera();
  await result(MacCamera.start(camera, options.facing === "user"), $readVoid);
  return new MacSession(camera);
};
