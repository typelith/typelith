import { PlatformError } from "@lapisui/capability-types";
import { objc } from "lith:ffi";
import { existsSync } from "lith:fs";
import { resolve } from "lith:path";
import { spawn } from "lith:process";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { isBundled } from "./macos-files.js";
import { checkUrl } from "./open-url.js";

const ALERT_FIRST_BUTTON = 1000n; // NSAlertFirstButtonReturn
let storeKitLoaded = false;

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

async function dialog(message: string, isConfirm: boolean): Promise<boolean> {
  using app = await App.NSApplication.getSharedApplication();
  using modal = await App.NSAlert.init();
  await modal.setMessageText(message);
  using ok = await modal.addButtonWithTitle("OK");
  void ok;
  if (isConfirm) {
    using cancel = await modal.addButtonWithTitle("Cancel");
    await cancel.setKeyEquivalent("\u001b");
  }
  const candidates: App.NSWindow[] = [];
  let owner: App.NSWindow | null = null;
  try {
    const main = await app.getMainWindow() ?? await app.getKeyWindow();
    if (main !== null) {
      owner = main;
      candidates.push(main);
    } else {
      const windows = await app.getWindows();
      candidates.push(...windows);
      for (const w of windows) {
        if (await w.getCanBecomeMainWindow()) { owner = w; break; }
      }
    }
    const response = owner !== null
      ? await new Promise<bigint>((resolve, reject) => {
          modal.beginSheetModalForWindowCompletionHandler(owner!, resolve).catch(reject);
        })
      : await modal.runModal();
    return response === ALERT_FIRST_BUTTON;
  } finally {
    for (const w of candidates) w.close();
  }
}

export const alert: typeof Contract.alert = async message => { await dialog(message, false); };
export const confirm: typeof Contract.confirm = async message => dialog(message, true);

export const requestReview: typeof Contract.requestReview = async () => {
  if (!isBundled()) throw new PlatformError("UNSUPPORTED_OS", "review requires an application bundle with an App Store receipt");
  using bundle = App.NSBundle.mainBundle;
  using receipt = bundle.appStoreReceiptURL;
  const path = receipt?.path ?? null;
  if (path === null || !existsSync(path))
    throw new PlatformError("UNSUPPORTED_OS", "review requires an application bundle with an App Store receipt");
  if (!storeKitLoaded) { objc.load("StoreKit"); storeKitLoaded = true; }
  await App.SKStoreReviewController.requestReview();
};
