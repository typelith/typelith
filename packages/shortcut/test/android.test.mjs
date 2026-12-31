// @lapisui/shortcut on Android: dev/release E2E with real KeyEvents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, afterPrefix, buildApk, installAndStart, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eshortcut";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK dispatches real Android Ctrl+K KeyEvents through @lapisui/shortcut (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/shortcut-main.ts"), appId: APP, name: "E2EShortcut", mode });
    try {
      installAndStart(built.apk, APP);
      const reg = JSON.parse(waitLog(afterPrefix("registered "), "registered"));
      assert.deepEqual(reg, { globalErr: "UNSUPPORTED_OPTION", badErr: "UNSUPPORTED_OPTION", eff: "Ctrl+K" });

      // Inject real Android hardware Ctrl+K chord into LapisActivity.dispatchKeyEvent
      const key1 = adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_K");
      assert.equal(key1.status, 0, key1.stderr);
      const hit = JSON.parse(waitLog(afterPrefix("triggered "), "triggered"));
      assert.deepEqual(hit, { count: 1 });

      const unreg = JSON.parse(waitLog(afterPrefix("unregistered "), "unregistered"));
      assert.deepEqual(unreg, { changesEnded: true });

      // Inject Ctrl+K again after unregister — handler must NOT fire
      const key2 = adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_K");
      assert.equal(key2.status, 0, key2.stderr);
      const after = JSON.parse(waitLog(afterPrefix("after_close "), "after_close"));
      assert.deepEqual(after, { count: 1 });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
