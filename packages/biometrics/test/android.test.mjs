// @lapisui/biometrics on Android: unit tests + drift check + dev/release E2E on the real Android emulator
// driving BiometricPrompt with `adb -s emulator-5554 emu finger touch 1` (after enrolling fingerprint) and cancelling via negative button.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BIOMETRIC_ERROR_HW_UNAVAILABLE, BIOMETRIC_ERROR_NONE_ENROLLED, BIOMETRIC_ERROR_NO_HARDWARE, BIOMETRIC_SUCCESS,
  ERROR_CANCELED, ERROR_HW_NOT_PRESENT, ERROR_LOCKOUT, ERROR_NEGATIVE_BUTTON, ERROR_USER_CANCELED,
  outcomeOfError, statusOf,
} from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, clearPin, ensureEmulatorFingerprint, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebiometrics";
const skip = skipReason();
after(() => { if (!skip) clearPin(); });
registerDriftTest(test, assert, PKG);

test("BiometricManager status and BiometricPrompt error mapping", () => {
  assert.equal(statusOf(BIOMETRIC_SUCCESS), "available");
  assert.equal(statusOf(BIOMETRIC_ERROR_NONE_ENROLLED), "not-enrolled");
  assert.equal(statusOf(BIOMETRIC_ERROR_NO_HARDWARE), "unavailable");
  assert.equal(statusOf(BIOMETRIC_ERROR_HW_UNAVAILABLE), "unavailable");
  assert.equal(outcomeOfError(ERROR_USER_CANCELED), "cancelled");
  assert.equal(outcomeOfError(ERROR_CANCELED), "cancelled");
  assert.equal(outcomeOfError(ERROR_NEGATIVE_BUTTON), "cancelled");
  assert.equal(outcomeOfError(ERROR_LOCKOUT), "locked-out");
  assert.equal(outcomeOfError(ERROR_HW_NOT_PRESENT), "hardware-unavailable");
  assert.equal(outcomeOfError(14), "hardware-unavailable"); // no screen lock to fall back on (API 29)
});

for (const mode of ["dev", "release"]) {
  test(`a lith APK drives real Android BiometricPrompt with emulator fingerprint (${mode})`, { skip }, async () => {
    assert.ok(ensureEmulatorFingerprint(), "emulator has an enrolled fingerprint");
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/biometrics-main.ts"), appId: APP, name: "E2EBiometrics", mode });
    try {
      installAndStart(built.apk, APP, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });
      assert.equal(JSON.parse(waitLog(afterPrefix("status "), "status")), "available");

      // 1. Authenticate via real BiometricPrompt + simulated finger touch 1
      waitLog(ls => ls.includes("auth1_start") || undefined, "auth1_start");
      const prompt1 = findUiCenter(/<node[^>]*text="Lith Biometric E2E"[^>]*>/, 18);
      assert.ok(prompt1, "BiometricPrompt displayed our reason title");
      const touch = adb("emu", "finger", "touch", "1");
      assert.equal(touch.status, 0, touch.stderr);
      assert.equal(JSON.parse(waitLog(afterPrefix("auth1 "), "auth1")), "authenticated");

      // 2. Cancel via negative button ("Abort")
      waitLog(ls => ls.includes("auth2_start") || undefined, "auth2_start");
      const abortBtn = findUiCenter(/<node[^>]*text="Abort"[^>]*>/, 18);
      assert.ok(abortBtn, "BiometricPrompt displayed custom cancelLabel 'Abort'");
      adb("shell", "input", "tap", String(abortBtn.x), String(abortBtn.y));
      assert.equal(JSON.parse(waitLog(afterPrefix("auth2 "), "auth2")), "cancelled");

      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(APP);
      built.cleanup();
    }
  });
}
