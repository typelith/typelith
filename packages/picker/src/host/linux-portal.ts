// The request flow of org.freedesktop.portal.FileChooser: the portal answers a call with a Request object path and
// delivers the outcome later as `Request.Response(code, results)`. The path is predictable from our unique name and the
// `handle_token` we pass, so the Response match is added BEFORE the call (a fast answer cannot be missed).
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { fileURLToPath } from "lith:path";
import { DBusTransport, dbusErrorName, dbusServiceAbsent, platformCode } from "@typelith/bindgen-dbus";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { FileChooser, Request, installTransport, type DBusValue } from "../gen/linux.gen.js";

import { createPortalRequest, PORTAL as NAME, PORTAL_PATH } from "@typelith/bindgen-dbus/portal";
const BUS = { kind: "session" } as const;

const transport = new DBusTransport({ "portal:Request.dbusClose": { ...DBUS_MEMBERS["portal:Request.dbusClose"]!, noReply: true } }, DBUS_MEMBERS);
installTransport(transport);

export type Options = Map<string, DBusValue>;
export interface Outcome {
  /** 0 the user chose; 1 cancelled (the Cancel button) or 2 ended (the GTK backend answers 2 when the dialog is closed with Escape / the window close): both mean "no choice". */
  readonly response: number;
  readonly results: ReadonlyMap<string, DBusValue>;
}

export const text = (value: string): DBusValue => ({ kind: "string", value });
export const flag = (value: boolean): DBusValue => ({ kind: "bool", value });

/** A failure of the portal in the package's vocabulary: no portal / no FileChooser backend → UNSUPPORTED_OS, the module's own codes kept. */
export function fail(error: unknown): PlatformError {
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  const name = dbusErrorName(error);
  if (dbusServiceAbsent(error) || name === "org.freedesktop.DBus.Error.UnknownMethod" || name === "org.freedesktop.DBus.Error.UnknownInterface"
    || name === "org.freedesktop.portal.Error.NotFound") return new PlatformError("UNSUPPORTED_OS", error);
  if (name === "org.freedesktop.portal.Error.NotAllowed") return new PlatformError("PERMISSION_DENIED", error);
  const code = platformCode(error);
  return new PlatformError(code === null ? "INTERNAL" : code as PlatformErrorCode, error);
}

const portalRequest = createPortalRequest(transport, (bus, name, path) => Request.proxy(bus, name, path), fail);

export async function ask(kind: "open" | "save", title: string, options: Options): Promise<Outcome> {
  const window = currentLifecycle();
  const chooser = FileChooser.proxy(BUS, NAME, PORTAL_PATH);
  const { code, results } = await portalRequest(opts => kind === "open"
    ? chooser.openFile("", title, opts) : chooser.saveFile("", title, opts), { options, signal: window?.mounted ? window.closing : undefined });
  return { response: code, results };
}

/** What the user chose, as paths. A choice that is no file of this machine (a file manager may offer remote ones) is an error, not no choice. */
export function chosenPaths(outcome: Outcome): string[] {
  const uris = outcome.results.get("uris");
  if (uris === undefined || uris.kind !== "array") return [];
  return uris.items.map(item => {
    try {
      return fileURLToPath(item.kind === "string" ? item.value : "");
    } catch (error) {
      throw new PlatformError("UNSUPPORTED_OPTION", error);
    }
  });
}
