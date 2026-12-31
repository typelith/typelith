import { PlatformError } from "@lapisui/capability-types";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { DBusTransport, dbusErrorName, dbusServiceAbsent, fds, platformCode } from "@typelith/bindgen-dbus";
import { createPortalRequest } from "@typelith/bindgen-dbus/portal";
import type { CameraSession } from "../contract.d.ts";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { Camera, Request, installTransport } from "../gen/linux.gen.js";

const transport = new DBusTransport({ "camera:Request.dbusClose": { ...DBUS_MEMBERS["camera:Request.dbusClose"]!, noReply: true } }, DBUS_MEMBERS);
installTransport(transport);
const portalRequest = createPortalRequest(transport, (bus, name, path) => Request.proxy(bus, name, path), failure);
const session = { kind: "session" } as const;
const desktop = "org.freedesktop.portal.Desktop";
const path = "/org/freedesktop/portal/desktop";
function camera() { return Camera.proxy(session, desktop, path); }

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

function failure(error: unknown): PlatformError {
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  const name = dbusErrorName(error);
  if (name === "org.freedesktop.portal.Error.NotAllowed" || platformCode(error) === "PERMISSION_DENIED") return new PlatformError("PERMISSION_DENIED", error);
  if (dbusServiceAbsent(error) || name === "org.freedesktop.DBus.Error.UnknownMethod" || name === "org.freedesktop.DBus.Error.UnknownInterface") return new PlatformError("UNSUPPORTED_OS", error);
  return new PlatformError("INTERNAL", error);
}

// There is no permission query on Camera. A remote can only be opened with an existing grant.
export async function getPermission(): Promise<"prompt" | "granted" | "denied"> {
  try {
    const proxy = camera();
    await present(proxy);
    fds.close(await proxy.openPipeWireRemote(new Map()));
    return "granted";
  } catch (error) {
    const e = failure(error);
    if (e.code === "PERMISSION_DENIED") return "prompt";
    throw e;
  }
}

// The caller owns the returned DBusFd handle. It is not an external texture slot.
export async function openRemote(): Promise<number> {
  const window = currentLifecycle();
  const closing = window?.mounted ? window.closing : undefined;
  try {
    const proxy = camera();
    await present(proxy);
    const timeout = new AbortController();
    const signal = closing ? AbortSignal.any([closing, timeout.signal]) : timeout.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { code } = await portalRequest(async options => {
        const handle = await proxy.accessCamera(options);
        timer = setTimeout(() => timeout.abort(), 120000);
        return handle;
      }, { signal });
      if (code !== 0) throw new PlatformError(code === 1 ? "USER_CANCELLED" : "PERMISSION_DENIED");
    } finally {
      clearTimeout(timer);
    }
    if (closing?.aborted) throw new PlatformError("USER_CANCELLED");
    return await proxy.openPipeWireRemote(new Map());
  } catch (error) { throw failure(error); }
}

export async function open(options: { facing?: "user" | "environment" } = {}): Promise<CameraSession> {
  if (options.facing !== undefined) throw new PlatformError("UNSUPPORTED_OPTION");
  throw new PlatformError("NOT_IMPLEMENTED", "The Linux renderer cannot import a PipeWire remote into an external texture yet");
}
