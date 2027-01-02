import { PlatformError } from "@lapisui/capability-types";
import { objc } from "lith:ffi";
import { existsSync } from "lith:fs";
import type * as Contract from "../../contract.d.ts";
import * as App from "../../gen/macos.gen.js";
import { isBundled } from "../macos-files.js";

let storeKitLoaded = false;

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
