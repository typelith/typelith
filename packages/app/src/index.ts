import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { AppInfo, AppDirs, OpenedFile, Launch, Locale, Autostart } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type OwnedSource, type Feed, type UserAction } from "@lapisui/capability-types";
export const launches: typeof Contract.launches = host.launches;
export const singleInstance: typeof Contract.singleInstance = host.singleInstance;
export const info: typeof Contract.info = host.info;
export const dirs: typeof Contract.dirs = host.dirs;
export const openUrl: typeof Contract.openUrl = host.openUrl;
export const openSettings: typeof Contract.openSettings = host.openSettings;
export const revealFile: typeof Contract.revealFile = host.revealFile;
export const setBadge: typeof Contract.setBadge = host.setBadge;
export const locale: typeof Contract.locale = host.locale;
export const watchLocale: typeof Contract.watchLocale = host.watchLocale;
export const autostart: typeof Contract.autostart = host.autostart;
