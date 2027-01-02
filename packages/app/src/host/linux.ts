// Linux. What a user session offers without a toolkit: the XDG OpenURI portal
// (openUrl), org.freedesktop.FileManager1 (revealFile), timedate1 / locale1 / the Settings portal (locale), XDG
// autostart files, the per-user XDG directories, and command-line / single-instance launches. setBadge is
// NOT_IMPLEMENTED (a Unity LauncherEntry signal). UNSUPPORTED_OS: openSettings (no per-application settings page).
import { dbus } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { windowClosing } from "@lapisui/core/window-runtime";
import { PlatformError } from "@lapisui/capability-types";
import { PORTAL, PORTAL_PATH, portalRequest } from "@typelith/bindgen-dbus/portal";
import { OpenURI } from "../gen/linux.gen.js";
import { autostart } from "./linux-autostart.js";
import { dirs, info, launches, revealFile } from "./linux-files.js";
import { singleInstance } from "./linux-instance.js";
import { locale, watchLocale } from "./linux-locale.js";
import { checkUrl } from "./open-url.js";

export { info, dirs, revealFile, launches, singleInstance, autostart, locale, watchLocale };

export async function openUrl(url: string): Promise<boolean> {
  const target = checkUrl(url);
  const { code } = await portalRequest((bus, options) => {
    options.set("ask", dbus.variant("b", false));
    return new OpenURI(bus, PORTAL, PORTAL_PATH).openURI("", target, options);
  }, { timeoutMs: 20000, signal: windowClosing() });
  return code === 0;
}
openUrl satisfies typeof Contract.openUrl;

/** No per-application settings page on a Linux desktop to open. */
export async function openSettings(): Promise<void> {
  throw new PlatformError("UNSUPPORTED_OS", "no per-application settings page on Linux");
}
openSettings satisfies typeof Contract.openSettings;

export const setBadge: typeof Contract.setBadge = async () => {
  throw new PlatformError("NOT_IMPLEMENTED", "the launcher badge (a Unity LauncherEntry signal)");
};
