// Android: @lapisui/play-billing over `jni` of `lith:ffi` (no handwritten Java).
// Not written yet: probes the Google Play Store (com.android.vending) and the optional com.android.billingclient:billing:9.x AAR.
// A device without the Play Store has no Play Billing (UNSUPPORTED_OS); elsewhere NOT_IMPLEMENTED.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { Context } from "../gen/android.gen.js";

const PLAY_STORE_PACKAGE = "com.android.vending";
const BILLING_CLIENT_CLASS = "com.android.billingclient.api.BillingClient";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

function isPlayStoreInstalled(): boolean {
  try {
    using pm = app().getPackageManager();
    if (pm === null) return false;
    using info = pm.getPackageInfo(PLAY_STORE_PACKAGE, 0);
    return info !== null;
  } catch {
    return false;
  }
}

function hasBillingClientLibrary(): boolean {
  try {
    using _cls = jni.find(BILLING_CLIENT_CLASS).toObject();
    return true;
  } catch {
    return false;
  }
}

export const open: typeof Contract.open = async () => {
  app();
  if (!isPlayStoreInstalled()) {
    throw new PlatformError("UNSUPPORTED_OS", "Google Play Billing requires Google Play Store (com.android.vending)");
  }
  if (!hasBillingClientLibrary()) {
    throw new PlatformError("NOT_IMPLEMENTED", "com.android.billingclient:billing:9.x AAR is not bundled in this APK");
  }
  throw new PlatformError("NOT_IMPLEMENTED", "Google Play Billing 9.x bridge requires Play Billing AAR integration");
};
