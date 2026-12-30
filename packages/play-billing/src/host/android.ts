// Android: @lapisui/play-billing.
// Not written yet: probes the Google Play Store (com.android.vending) and the optional com.android.billingclient:billing:9.x AAR
// via LapisBilling. A device without the Play Store has no Play Billing (UNSUPPORTED_OS); elsewhere NOT_IMPLEMENTED.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { Context, LapisBilling, LapisContext, installTransport } from "../gen/android.gen.js";

const applicationContext = androidApplication(createAndroidBinding(JNI_TABLE, installTransport), () => LapisContext.application());

export const createBillingClient: typeof Contract.createBillingClient = async () => {
  const app = applicationContext();
  if (!LapisBilling.isPlayStoreInstalled(app)) {
    throw new PlatformError("UNSUPPORTED_OS", "Google Play Billing requires Google Play Store (com.android.vending)");
  }
  if (!LapisBilling.hasBillingClientLibrary()) {
    throw new PlatformError("NOT_IMPLEMENTED", "com.android.billingclient:billing:9.x AAR is not bundled in this APK");
  }
  throw new PlatformError("NOT_IMPLEMENTED", "Google Play Billing 9.x bridge requires Play Billing AAR integration");
};
