// E2E test program for @lapisui/play-billing on Android.
import { PlatformError, createBillingClient } from "@lapisui/play-billing";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  try {
    let code = "";
    try {
      await createBillingClient();
    } catch (e) {
      code = e instanceof PlatformError ? e.code : String(e);
    }
    logLine("billing " + JSON.stringify({ code }));
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();
