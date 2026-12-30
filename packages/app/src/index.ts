import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { AppInfo, AppDirs, DeepLink, OpenItemSelection, OpenItems, Activation, Consumer, Instance, AutostartStatus, Locale } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const info: typeof Contract.info = host.info;
export const dirs: typeof Contract.dirs = host.dirs;
export const openUrl: typeof Contract.openUrl = host.openUrl;
export const openSettings: typeof Contract.openSettings = host.openSettings;
export const setBadge: typeof Contract.setBadge = host.setBadge;
export const revealFile: typeof Contract.revealFile = host.revealFile;
export const deepLinks: typeof Contract.deepLinks = host.deepLinks;
export const openItems: typeof Contract.openItems = host.openItems;
export const acquireSingleInstance: typeof Contract.acquireSingleInstance = host.acquireSingleInstance;
export const autostartStatus: typeof Contract.autostartStatus = host.autostartStatus;
export const setAutostart: typeof Contract.setAutostart = host.setAutostart;
