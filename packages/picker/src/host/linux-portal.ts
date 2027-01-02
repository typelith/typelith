// The request flow of org.freedesktop.portal.FileChooser: the portal answers a call with a Request object path and
// delivers the outcome later as `Request.Response(code, results)`. The path is predictable from our unique name and the
// `handle_token` we pass, so the Response match is added BEFORE the call (a fast answer cannot be missed).
import { dbus } from "lith:ffi";
import type { PlatformError } from "@lapisui/capability-types";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { busError } from "@typelith/bindgen-dbus/errors";
import { PORTAL, PORTAL_PATH, portalRequest } from "@typelith/bindgen-dbus/portal";
import { FileChooser } from "../gen/linux.gen.js";
import { localPath } from "./posix-picker.js";

export type Options = Map<string, dbus.Variant>;
export interface Outcome {
  /** 0 the user chose; 1 cancelled (the Cancel button) or 2 ended (the GTK backend answers 2 when the dialog is closed with Escape / the window close): both mean "no choice". */
  readonly response: number;
  readonly results: ReadonlyMap<string, dbus.Variant>;
}

export const text = (value: string): dbus.Variant => dbus.variant("s", value);
export const flag = (value: boolean): dbus.Variant => dbus.variant("b", value);

const ERRORS = {
  "org.freedesktop.portal.Error.NotFound": "UNSUPPORTED_OS",
  "org.freedesktop.portal.Error.NotAllowed": "PERMISSION_DENIED",
  "org.freedesktop.DBus.Error.UnknownObject": "INTERNAL",
  "org.freedesktop.DBus.Error.UnknownProperty": "INTERNAL",
} as const;

/** A failure of the portal in the package's vocabulary: no portal / no FileChooser backend → UNSUPPORTED_OS, the module's own codes kept. */
export const fail = (error: unknown): PlatformError => busError(error, ERRORS);

export async function ask(kind: "open" | "save", title: string, options: Options): Promise<Outcome> {
  const window = currentLifecycle();
  const { code, results } = await portalRequest((bus, opts) => {
    const chooser = new FileChooser(bus, PORTAL, PORTAL_PATH);
    return kind === "open" ? chooser.openFile("", title, opts) : chooser.saveFile("", title, opts);
  }, { options, signal: window?.mounted ? window.closing : undefined, mapError: fail });
  return { response: code, results };
}

/** What the user chose, as paths. A choice that is no file of this machine (a file manager may offer remote ones) is an error, not no choice. */
export function chosenPaths(outcome: Outcome): string[] {
  const uris = outcome.results.get("uris");
  if (uris === undefined || uris.signature !== "as") return [];
  return uris.get("as").map(localPath);
}
