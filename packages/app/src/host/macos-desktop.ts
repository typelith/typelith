import { PlatformError } from "@lapisui/capability-types";
import { existsSync } from "lith:fs";
import { resolve } from "lith:path";
import { spawn } from "lith:process";
import type * as Contract from "../contract.d.ts";
import { Application, Desktop } from "./macos-services.js";
import { checkUrl } from "./open-url.js";

/** False when no application takes the URL. */
export const openUrl: typeof Contract.openUrl = async url => {
  // An absolute URL with a scheme never reads as an option.
  const child = spawn("/usr/bin/open", [checkUrl(url)], { stdio: "ignore" });
  return (await child.exited).status === 0;
};

export const openSettings: typeof Contract.openSettings = async () => {
  throw new PlatformError("UNSUPPORTED_OS", "no per-application settings page on macOS");
};

export const setBadge: typeof Contract.setBadge = async count => {
  if (count !== null && (!Number.isSafeInteger(count) || count < 0)) throw new PlatformError("UNSUPPORTED_OPTION");
  await Desktop.badge(count === null ? undefined : String(count));
};

export const revealFile: typeof Contract.revealFile = async value => {
  if (typeof value !== "string") throw new PlatformError("UNSUPPORTED_OPTION", "a Source has no path to reveal");
  if (!value || value.includes("\0")) throw new PlatformError("UNSUPPORTED_OPTION", "invalid path");
  const path = resolve(value);
  if (!existsSync(path)) throw new PlatformError("UNSUPPORTED_OPTION", `no such file: ${path}`);
  await Desktop.reveal(path);
};

export const alert: typeof Contract.alert = async message => { await Desktop.dialog(message, false); };
export const confirm: typeof Contract.confirm = async message => Desktop.dialog(message, true);

export const requestReview: typeof Contract.requestReview = async () => {
  if (!Application.bundled() || !await Desktop.review())
    throw new PlatformError("UNSUPPORTED_OS", "review requires an application bundle with an App Store receipt");
};
