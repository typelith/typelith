import type { dbus } from "lith:ffi";
import { PlatformError } from "@lapisui/capability-types";
import { windowClosing } from "@lapisui/core/window-runtime";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { busError, dbusErrorName } from "@typelith/bindgen-dbus/errors";
import { PORTAL, PORTAL_PATH, portalRequest } from "@typelith/bindgen-dbus/portal";
import type * as Contract from "../contract.d.ts";
import { Camera } from "../gen/linux.gen.js";

const ERRORS = {
  "org.freedesktop.portal.Error.NotAllowed": "PERMISSION_DENIED",
  "org.freedesktop.DBus.Error.UnknownObject": "INTERNAL",
  "org.freedesktop.DBus.Error.UnknownProperty": "INTERNAL",
} as const;
const failure = (error: unknown): PlatformError => busError(error, ERRORS);

async function present(proxy: Camera): Promise<void> {
  let found: boolean;
  try {
    found = await proxy.getIsCameraPresent();
  } catch (error) {
    // what GDBus answers for a property of an interface that the portal does not have (no back end asks for access)
    throw dbusErrorName(error) === "org.freedesktop.DBus.Error.InvalidArgs" ? new PlatformError("UNSUPPORTED_OS", error) : error;
  }
  if (!found) throw new PlatformError("HARDWARE_UNAVAILABLE");
}

// There is no permission query on Camera. A remote can only be opened with an existing grant.
async function getPermission(): Promise<"prompt" | "granted" | "denied"> {
  try {
    const proxy = new Camera(await sessionBus(), PORTAL, PORTAL_PATH);
    await present(proxy);
    (await proxy.openPipeWireRemote(new Map())).close();
    return "granted";
  } catch (error) {
    const e = failure(error);
    if (e.code === "PERMISSION_DENIED") return "prompt";
    throw e;
  }
}

export const permission: typeof Contract.permission = {
  get: getPermission,
  async request() {
    if (await getPermission() === "granted") return "granted";
    try {
      (await openRemote()).close();
      return "granted";
    } catch (error) {
      const e = failure(error);
      if (e.code === "PERMISSION_DENIED") return "denied";
      if (e.code === "USER_CANCELLED") return "prompt";
      throw e;
    }
  },
};

// The caller owns the returned FileDescriptor. It is not an external texture slot.
export async function openRemote(): Promise<dbus.FileDescriptor> {
  const closing = windowClosing();
  try {
    const proxy = new Camera(await sessionBus(), PORTAL, PORTAL_PATH);
    await present(proxy);
    const timeout = new AbortController();
    const signal = closing ? AbortSignal.any([closing, timeout.signal]) : timeout.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { code } = await portalRequest(async (_bus, options) => {
        const handle = await proxy.accessCamera(options);
        timer = setTimeout(() => timeout.abort(), 120000);
        return handle;
      }, { signal, mapError: failure });
      if (code !== 0) throw new PlatformError(code === 1 ? "USER_CANCELLED" : "PERMISSION_DENIED");
    } finally {
      clearTimeout(timer);
    }
    if (closing?.aborted) throw new PlatformError("USER_CANCELLED");
    return await proxy.openPipeWireRemote(new Map());
  } catch (error) { throw failure(error); }
}

export async function open(options: { facing?: "user" | "environment" } = {}): Promise<Contract.CameraSession> {
  if (options.facing !== undefined) throw new PlatformError("UNSUPPORTED_OPTION");
  throw new PlatformError("NOT_IMPLEMENTED", "The Linux renderer cannot import a PipeWire remote into an external texture yet");
}
