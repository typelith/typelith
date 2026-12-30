import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("UNSUPPORTED_OS"); }
async function reject(): Promise<never> { return fail(); }

export const info: typeof Contract.info = reject;
export const dirs: typeof Contract.dirs = reject;
export const openUrl: typeof Contract.openUrl = reject;
export const openSettings: typeof Contract.openSettings = reject;
export const setBadge: typeof Contract.setBadge = reject;
export const revealFile: typeof Contract.revealFile = reject;
export const deepLinks: typeof Contract.deepLinks = fail;
export const openItems: typeof Contract.openItems = fail;
export const acquireSingleInstance: typeof Contract.acquireSingleInstance = reject;
export const autostartStatus: typeof Contract.autostartStatus = async () => "unsupported";
export const setAutostart: typeof Contract.setAutostart = async () => "unsupported";
export const requestReview: typeof Contract.requestReview = reject;
export const locale: typeof Contract.locale = reject;
export const watchLocale: typeof Contract.watchLocale = fail;
export const beginCompletion: typeof Contract.beginCompletion = reject;
export const alert: typeof Contract.alert = reject;
export const confirm: typeof Contract.confirm = reject;
