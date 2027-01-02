import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { latest, queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const launches: typeof Contract.launches = opts => queued(reject, opts?.signal);
export const singleInstance: typeof Contract.singleInstance = reject;
export const info: typeof Contract.info = reject;
export const dirs: typeof Contract.dirs = reject;
export const openUrl: typeof Contract.openUrl = reject;
export const openSettings: typeof Contract.openSettings = reject;
export const revealFile: typeof Contract.revealFile = reject;
export const setBadge: typeof Contract.setBadge = reject;
export const locale: typeof Contract.locale = reject;
export const watchLocale: typeof Contract.watchLocale = opts => latest(reject, opts?.signal);
export const autostart: Contract.Autostart = { get: reject, set: reject };
