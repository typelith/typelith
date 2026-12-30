// @lapisui/shortcut on Android: parser unit tests + drift check + dev/release E2E with real KeyEvents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { META_ALT_ON, META_CTRL_ON, META_META_ON, META_SHIFT_ON, parseAndroidAccelerator } from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, installAndStart, registerDriftTest, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eshortcut";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("parseAndroidAccelerator maps modifiers and keys accurately", () => {
  assert.deepEqual(parseAndroidAccelerator("Ctrl+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.deepEqual(parseAndroidAccelerator("Meta+Shift+P"), { keyCode: 44, metaState: META_META_ON | META_SHIFT_ON });
  assert.deepEqual(parseAndroidAccelerator("Alt+Space"), { keyCode: 62, metaState: META_ALT_ON });
  assert.deepEqual(parseAndroidAccelerator("F5"), { keyCode: 135, metaState: 0 });
  assert.throws(() => parseAndroidAccelerator("Ctrl+Ctrl+A"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl+UnknownKey"), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(parseAndroidAccelerator("Cmd+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Command+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Super+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Control+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.throws(() => parseAndroidAccelerator("Option+K"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl++"), { code: "UNSUPPORTED_OPTION" });
});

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
