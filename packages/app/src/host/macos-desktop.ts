import { PlatformError } from "@lapisui/capability-types";
import { existsSync } from "lith:fs";
import { resolve } from "lith:path";
import { spawn } from "lith:process";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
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
  using app = await App.NSApplication.getSharedApplication();
  using tile = await app.getDockTile();
  await tile.setBadgeLabel(count === null ? null : String(count));
};

export const revealFile: typeof Contract.revealFile = async value => {
  if (typeof value !== "string") throw new PlatformError("UNSUPPORTED_OPTION", "a Source has no path to reveal");
  if (!value || value.includes("\0")) throw new PlatformError("UNSUPPORTED_OPTION", "invalid path");
  const path = resolve(value);
  if (!existsSync(path)) throw new PlatformError("UNSUPPORTED_OPTION", `no such file: ${path}`);
  using workspace = await App.NSWorkspace.getSharedWorkspace();
  using url = App.NSURL.fileURLWithPath(path);
  await workspace.activateFileViewerSelectingURLs([url]);
};
