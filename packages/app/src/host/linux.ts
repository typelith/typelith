// Linux. What a user session offers without a toolkit: the XDG OpenURI portal
// (openUrl), org.freedesktop.FileManager1 (revealFile), timedate1 / locale1 / the Settings portal (locale), XDG
// autostart files, the per-user XDG directories, and the start-up command line (deepLinks / openItems). setBadge is
// NOT_IMPLEMENTED (a Unity LauncherEntry signal). UNSUPPORTED_OS: openSettings (no per-application settings page),
// requestReview, alert and confirm (no portal or service shows a message box; that is the UI layer's).
import type * as Contract from "../contract.d.ts";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { PlatformError, type Lease } from "@lapisui/capability-types";
import { OpenURI } from "../gen/linux.gen.js";
import { SESSION } from "./linux-dbus.js";
import { PORTAL, PORTAL_PATH, portalRequest } from "./linux-portal.js";
import { autostartStatus, setAutostart } from "./linux-autostart.js";
import { deepLinks, dirs, info, openItems, revealFile } from "./linux-files.js";
import { locale, watchLocale } from "./linux-locale.js";
import { checkUrl } from "./open-url.js";

export { info, dirs, revealFile, deepLinks, openItems, autostartStatus, setAutostart, locale, watchLocale };

export async function openUrl(url: string): Promise<boolean> {
  const target = checkUrl(url);
  const window = currentLifecycle();
  const { code } = await portalRequest(async options => {
    options.set("ask", { kind: "bool", value: false });
    return OpenURI.proxy(SESSION, PORTAL, PORTAL_PATH).openURI("", target, options);
  }, { timeoutMs: 20000, signal: window?.mounted ? window.closing : undefined });
  return code === 0;
}
openUrl satisfies typeof Contract.openUrl;

/** No per-application settings page on a Linux desktop to open. */
export async function openSettings(): Promise<"accepted" | "declined"> {
  return reject("no per-application settings page on Linux");
}
openSettings satisfies typeof Contract.openSettings;

/** Background completion tokens are a mobile notion: nothing suspends a Linux process, so the lease is empty. */
export async function beginCompletion(_name: string): Promise<Lease> {
  return { close: async () => {}, [Symbol.asyncDispose]: async () => {} };
}
beginCompletion satisfies typeof Contract.beginCompletion;

async function reject(why: string): Promise<never> { throw new PlatformError("UNSUPPORTED_OS", why); }

export const setBadge: typeof Contract.setBadge = async () => { throw new PlatformError("NOT_IMPLEMENTED", "the launcher badge (a Unity LauncherEntry signal)"); };
export { acquireSingleInstance } from "./linux-instance.js";
export const requestReview: typeof Contract.requestReview = () => reject("no store review prompt on Linux");
export const alert: typeof Contract.alert = () => reject("no message box service; use the UI layer");
export const confirm: typeof Contract.confirm = () => reject("no message box service; use the UI layer");
