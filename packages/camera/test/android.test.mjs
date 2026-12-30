// @lapisui/camera on Android (preview and scanner: scanner.android.test.mjs): drift check + dev/release E2E against real Camera2 HAL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, answerPermission, buildApk, installAndStart, launch, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ecamera";
const skip = skipReason();
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { stem: "android-scanner" });

for (const mode of ["dev", "release"]) {
  test(`a lith APK opens Camera2 and captures a real JPEG frame through @lapisui/camera (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/camera-main.ts"), appId: APP, name: "E2ECamera", mode });
    try {
      // open() asks. Declined twice, Android never asks again, and the application still knows that after a restart.
      adb("uninstall", APP);
      installAndStart(built.apk, APP);
      assert.equal(waitLog(afterPrefix("before "), "before"), "prompt");
      answerPermission(false);
      assert.equal(waitLog(afterPrefix("refused 1 "), "refused 1"), "PERMISSION_DENIED denied");
      answerPermission(false);
      assert.equal(waitLog(afterPrefix("refused 2 "), "refused 2"), "PERMISSION_DENIED denied");
      adb("shell", "am", "force-stop", APP);
      launch(APP);
      assert.equal(waitLog(afterPrefix("before "), "before"), "denied");
      assert.equal(waitLog(afterPrefix("refused 2 "), "refused 2"), "PERMISSION_DENIED denied");

      adb("uninstall", APP);
      installAndStart(built.apk, APP);
      answerPermission(true);

      assert.equal(waitLog(afterPrefix("opened "), "opened"), "external-texture");

      // Verify CameraService ground truth: our app opened the real emulated Camera2 device
      const camDump = shell("dumpsys", "media.camera");
      assert.match(camDump, new RegExp(APP.replace(/\./g, "\\.")), "dumpsys media.camera shows our package as active camera client");

      const cap = JSON.parse(waitLog(afterPrefix("captured "), "captured"));
      assert.equal(cap.mime, "image/jpeg");
      assert.equal(cap.isJpeg, true, `expected valid JPEG (FF D8 ... FF D9), got size=${cap.size}`);
      // Upright (the phone is in portrait, its sensor is not), in the camera's full resolution
      const sizes = [...camDump.matchAll(/android\.scaler\.availableStreamConfigurations[^\n]*\n([^]*?)\n\s*android\./g)]
        .flatMap(m => [...m[1].matchAll(/\[?33 (\d+) (\d+) OUTPUT/g)].map(([, w, h]) => w * h));
      assert.ok(cap.height > cap.width, `the picture lies on its side: ${cap.width}×${cap.height}`);
      assert.ok(sizes.length > 0, "dumpsys lists the JPEG sizes");
      assert.equal(cap.width * cap.height, Math.max(...sizes));
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
