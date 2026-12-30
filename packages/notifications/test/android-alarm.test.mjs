// An application that only imports @lapisui/notifications/alarm, on an emulator: refused while notifications are off, and once they are
// allowed the notices appear at their time, one with an empty body and one without.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, apiLevel, buildApk, installAndStart, launch, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ealarmonly";
const posted = () => [...shell("dumpsys", "notification", "--noredact").split("Archive:")[0].matchAll(/NotificationRecord\([^)]*pkg=(\S+)[^\n]*?tag=(\S+)/g)]
  .filter(m => m[1] === APP).map(m => m[2]).filter(tag => tag !== "ranker_group").sort(); // Android 15 adds the head of a group of its own

test("alarms of an application that only imports /alarm", { skip: skipReason() || (apiLevel < 33 ? "NOT RUN: emulator below API 33" : false) }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/alarm-only-main.ts"), appId: APP, name: "E2EAlarmOnly", mode: "release" });
  try {
    installAndStart(built.apk, APP, { before: () => { adb("shell", "appops", "set", APP, "SCHEDULE_EXACT_ALARM", "allow"); } });
    assert.equal(waitLog(ls => ls[0], "its answer"), "refused PERMISSION_DENIED");
    const grant = adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
    assert.equal(grant.status, 0, grant.stderr);
    adb("shell", "am", "force-stop", APP);
    launch(APP);
    assert.equal(waitLog(ls => ls[0], "its answer"), "scheduled");
    until(() => posted().length === 2 || undefined, "both alarms have posted their notice", { seconds: 60 });
    assert.deepEqual(posted(), ["empty-body", "no-body"]);
  } finally {
    stopApp(APP);
    built.cleanup();
  }
});
