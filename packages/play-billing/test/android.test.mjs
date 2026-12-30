// @lapisui/play-billing on Android: drift check + dev/release E2E verifying typed UNSUPPORTED_OS without Play Store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterPrefix, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebilling";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

for (const mode of ["dev", "release"]) {
  test(`a lith APK probes Play Store and returns typed UNSUPPORTED_OS without Google Play (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/billing-main.ts"), appId: APP, name: "E2EBilling", mode });
    try {
      const hasPlay = shell("pm", "list", "packages", "com.android.vending").includes("com.android.vending");
      assert.equal(hasPlay, false, "AOSP emulator lith35 must not have com.android.vending");
      installAndStart(built.apk, APP);
      const res = JSON.parse(waitLog(afterPrefix("billing "), "billing"));
      assert.deepEqual(res, { code: "UNSUPPORTED_OS" });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

test("live Google Play Billing purchase flow", { skip: "NOT RUN: AOSP emulator lith35 has no Google Play Store (com.android.vending) or billing:9.x AAR" }, () => {});
