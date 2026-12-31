// Each JNI handle is a global reference, and a process has 51200: a notice that is shown again and again keeps none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { adb, appPid, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { screenshot } from "./android-ui.mjs";

const PKG = resolve(import.meta.dirname, "..");

test("on a device a thousand refreshes leave no global reference behind, and the last one is shown", { skip: skipReason() }, async t => {
  const appId = "dev.typelith.e2ehandles";
  /** From the runtime's own dump of the process ("JNI: CheckJNI is on; globals=123 (plus 4 weak)"). */
  const globals = () => {
    const dump = shell("su", "0", "debuggerd", "-j", appPid(appId)), found = /\bglobals=(\d+)/.exec(dump);
    assert.ok(found, "the runtime tells its global references: " + dump.slice(0, 300));
    return Number(found[1]);
  };
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/refresh-main.ts"), appId, name: "E2EHandles", mode: "release" });
  try {
    installAndStart(built.apk, appId, { before: () => { adb("shell", "pm", "grant", appId, "android.permission.POST_NOTIFICATIONS"); } });
    waitLog(lines => lines.includes("warm") || undefined, "warm");
    const before = globals();
    waitLog(lines => lines.includes("refreshed") || undefined, "refreshed", { seconds: 180 });
    const after = globals();
    t.diagnostic(`global references: ${before}, after 1000 refreshes ${after}`);
    const record = until(() => shell("dumpsys", "notification", "--noredact").split(/\n(?=\s*NotificationRecord\()/).find(r => r.includes(`pkg=${appId} `) && r.includes("android.title=String (Step 1000)")), "the last refresh is posted");
    assert.match(record, /android\.progress=Integer \(1000\)/);
    assert.match(record, /"Stop"[^]*"Reply"/);
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    screenshot("refreshed");
    assert.ok(after <= before + 20, `${before} global references, ${after} after 1000 refreshes`);
  } finally {
    shell("cmd", "statusbar", "collapse");
    stopApp(appId);
    built.cleanup();
  }
});
