// The whole body of a notice on Android: one line while it is folded, all of it when the user unfolds it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { findInNotice, screenshot } from "./android-ui.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebody";

/** The style and the body the system holds for the notice. */
function posted(title) {
  const record = shell("dumpsys", "notification", "--noredact").split(/\n(?=\s*NotificationRecord\()/).find(r => r.includes(`pkg=${APP} `) && r.includes(`android.title=String (${title})`));
  return record && { style: /android\.template=String \((.*)\)/.exec(record)?.[1], body: /android\.bigText=String \(([^)]*)\)/.exec(record)?.[1] };
}
const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
/** The text view of the unfolded body, and its height in pixels. */
function unfolded(title) {
  const found = findInNotice(title, /<node[^>]*resource-id="android:id\/big_text"[^>]*>/);
  assert.ok(found, `"${title}" unfolds`);
  const [, top, bottom] = /big_text"[^>]*bounds="\[\d+,(\d+)\]\[\d+,(\d+)\]"/.exec(found.ui);
  return Number(bottom) - Number(top);
}

test("an unfolded notice shows its whole body, also after an update and from an alarm", { skip: skipReason() }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/body-main.ts"), appId: APP, name: "E2EBody", mode: "release" });
  try {
    installAndStart(built.apk, APP, { before: () => {
      adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
      adb("shell", "appops", "set", APP, "SCHEDULE_EXACT_ALARM", "allow");
    } });
    waitLog(ls => ls.includes("shown Five lines") || undefined, "the first notice");
    screenshot("body-banner");
    assert.deepEqual(posted("Five lines"), { style: "android.app.Notification$BigTextStyle", body: lines(5) });
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    const five = unfolded("Five lines");
    screenshot("body-unfolded");
    waitLog(ls => ls.includes("shown Changed") || undefined, "the update");
    until(() => posted("Changed"), "the update is posted");
    const six = unfolded("Changed");
    assert.ok(six > five * 1.1 && six < five * 1.3, `one line more: ${five}, ${six}`);
    waitLog(ls => ls.includes("alarm") || undefined, "the alarm");
    until(() => posted("From an alarm"), "the alarm's notice");
    assert.deepEqual(posted("From an alarm"), { style: "android.app.Notification$BigTextStyle", body: lines(5) });
  } finally {
    shell("cmd", "statusbar", "collapse");
    stopApp(APP);
    built.cleanup();
  }
});
