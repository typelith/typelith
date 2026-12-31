// @lapisui/nfc on Android: dev/release E2E against NfcAdapter.
// Emulator lith35 has no NFC hardware; live tag tap & IsoDep transceive are explicitly marked NOT RUN.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2enfc";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK probes real NfcAdapter and returns typed HARDWARE_UNAVAILABLE without NFC hardware (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/nfc-main.ts"), appId: APP, name: "E2ENfc", mode });
    try {
      const hasNfc = shell("pm", "has-feature", "android.hardware.nfc").trim() === "true";
      installAndStart(built.apk, APP);
      const res = JSON.parse(waitLog(afterPrefix("nfc "), "nfc"));
      assert.equal(res.available, hasNfc);
      if (!hasNfc) {
        assert.equal(res.openErr, "HARDWARE_UNAVAILABLE");
        assert.equal(res.writeErr, "HARDWARE_UNAVAILABLE");
      }
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

test("live NFC tag tap & IsoDep transceive", { skip: "NOT RUN: Android emulator AVD lith35 has no NFC hardware (android.hardware.nfc=false)" }, () => {});
