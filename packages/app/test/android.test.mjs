// @lapisui/app on Android: the pure mapping, then end to end on the emulator. test/android/app-main.ts is built into a
// signed APK (dev and release) and started; its answers are compared with the platform's own: `dumpsys package` (the package name,
// data / cache directories exist as the app's), `dumpsys activity` (the system settings page of the app / the VIEW intent that has no
// handler), and for the locale `getprop` / `settings get system time_12_24` / `cmd locale` / `service call alarm` (the time zone), which
// the test changes while the app's watchLocale() runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { measurementOf, sameLocale } from "../src/host/android-map.ts";
import { adb, afterPrefix, apiLevel, buildApk, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eapp";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("measurement systems and locale comparison", () => {
  assert.deepEqual(["US", "GB", "DE", "LR", ""].map(measurementOf), ["us", "uk", "metric", "us", null]);
  const l = { language: "en-US", timeZone: "UTC", hour24: false, measurementSystem: "us" };
  assert.ok(sameLocale(l, { ...l }) && !sameLocale(l, { ...l, hour24: true }) && !sameLocale(l, { ...l, timeZone: "Asia/Tokyo" }));
});

const zone = () => shell("getprop", "persist.sys.timezone").trim();

for (const mode of ["dev", "release"]) {
  test(`a lith APK reads and watches the real locale through @lapisui/app (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/app-main.ts"), appId: APP, name: "E2EApp", mode });
    const saved = { zone: zone(), hours: shell("settings", "get", "system", "time_12_24").trim() };
    try {
      adb("shell", "settings", "put", "system", "time_12_24", "12");
      installAndStart(built.apk, APP, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });
      const info = JSON.parse(waitLog(afterPrefix("info "), "info"));
      assert.deepEqual(info.info, { id: APP, packaging: "apk" });
      // the platform's package record: the app's own data directory, and the files / cache directories exist as the app's
      const pkg = shell("dumpsys", "package", APP);
      const dataDir = /dataDir=(\S+)/.exec(pkg)?.[1];
      assert.ok(dataDir, "dumpsys package: dataDir");
      assert.equal(info.dirs.data, `${dataDir}/files`);
      assert.equal(info.dirs.cache, `${dataDir}/cache`);
      assert.equal(info.dirs.temp, `${dataDir}/cache/tmp`);
      if (mode === "dev") { // run-as needs a debuggable package: the dev APK is, the release APK is not
        const listing = shell("run-as", APP, "ls", "-d", info.dirs.temp);
        assert.match(listing, /cache\/tmp/, `the temp directory exists (run-as ls: ${listing.trim()})`);
      }
      const first = JSON.parse(waitLog(afterPrefix("locale "), "locale"));
      assert.equal(first.hour24, false, "settings time_12_24 = 12");
      assert.equal(first.timeZone, zone(), "the platform's persist.sys.timezone");
      assert.match(first.language, /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/, "a BCP-47 tag");
      const misc = JSON.parse(waitLog(afterPrefix("misc "), "misc"));
      assert.deepEqual(misc, { badge: "UNSUPPORTED_OS", autostart: "unsupported", scheme: "UNSUPPORTED_OPTION", intent: "UNSUPPORTED_OPTION", garbage: "UNSUPPORTED_OPTION", noHandler: misc.noHandler, settings: "accepted" });
      assert.equal(typeof misc.noHandler, "boolean");
      // ActivityTaskManager has the system Settings app in front, and its UI is the "App info" page of this very app (uiautomator)
      let top = "", ui = "";
      for (let i = 0; i < 20 && !ui.includes("E2EApp"); i++) {
        shell("sleep", "1");
        top = /topResumedActivity=ActivityRecord\{[^}]*\}/.exec(shell("dumpsys", "activity", "activities"))?.[0] ?? "";
        shell("uiautomator", "dump", "/sdcard/ui.xml");
        ui = shell("cat", "/sdcard/ui.xml");
      }
      assert.ok(top.includes("com.android.settings/"), `the system Settings is in front (${top})`);
      assert.ok(ui.includes('text="E2EApp"'), "Settings shows the app info page of the E2EApp label");
      waitLog(ls => ls.includes("watching") || undefined, "watching");
      // the user changes the 12 / 24 hour setting and the time zone: the feed delivers both
      adb("shell", "settings", "put", "system", "time_12_24", "24");
      const tz = first.timeZone === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
      const set = adb("shell", "service", "call", "alarm", "3", "s16", tz);
      assert.equal(set.status, 0, set.stderr);
      assert.equal(zone(), tz, "the platform took the new time zone");
      const now = waitLog(ls => ls.filter(l => l.startsWith("watch ")).map(l => JSON.parse(l.slice(6))).find(l => l.hour24 === true && l.timeZone === tz), "a watch snapshot with 24 h and the new zone");
      assert.equal(now.language, first.language);
    } finally {
      adb("shell", "settings", "put", "system", "time_12_24", saved.hours === "null" ? "12" : saved.hours);
      adb("shell", "service", "call", "alarm", "3", "s16", saved.zone);
      shell("input", "keyevent", "KEYCODE_BACK");
      shell("input", "keyevent", "KEYCODE_HOME");
      shell("am", "force-stop", "com.android.settings");
      stopApp(APP);
      built.cleanup();
    }
  });

  test(`a lith APK receives cold/warm deepLinks and SEND openItems through @lapisui/app (${mode})`, { skip }, async () => {
    const appId = `${APP}.intents`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/intents-main.ts"), appId, name: "E2EAppIntents", mode, schemes: ["lithtest"], shareTypes: ["image/*"] });
    let mediaUri = "";
    try {
      const install = adb("install", "-r", built.apk);
      assert.equal(install.status, 0, `${install.stdout}${install.stderr}`);
      const targets = type => shell("cmd", "package", "query-activities", "--brief", "-a", "android.intent.action.SEND", "-t", type);
      assert.ok(targets("image/png").includes(appId + "/"), "a share target for what the application declared");
      assert.ok(!targets("text/plain").includes(appId + "/"), "and for nothing else");
      // Insert a real text file into Android MediaStore to test content:// URI read grant via ACTION_SEND.
      const fname = `lith-open-e2e-${mode}-${Date.now()}.txt`;
      const ins = adb("shell", "content", "insert", "--uri", "content://media/external/downloads", "--bind", `_display_name:s:${fname}`, "--bind", "mime_type:s:text/plain", "--bind", "relative_path:s:Download/");
      assert.equal(ins.status, 0, `${ins.stdout}${ins.stderr}`);
      const q = shell("content", "query", "--uri", "content://media/external/downloads", "--projection", "_id:_display_name");
      const idMatch = new RegExp(`_id=(\\d+), _display_name=${fname.replace(/\./g, "\\.")}`).exec(q);
      assert.ok(idMatch, `MediaStore query found ${fname} (${q})`);
      mediaUri = `content://media/external/downloads/${idMatch[1]}`;
      const write = adb("shell", `printf 'hello from openItems' | content write --uri '${mediaUri}'`);
      assert.equal(write.status, 0, write.stderr);

      adb("shell", "am", "force-stop", appId);
      adb("logcat", "-c");
      // 1. Cold-start launch via VIEW intent with registered custom scheme (proves manifest intent-filter + LapisActivity onCreate)
      const coldStart = adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", "lithtest://cold/item?k=42");
      assert.equal(coldStart.status, 0, coldStart.stderr);
      assert.equal(JSON.parse(waitLog(afterPrefix("cold1 "), "cold1")), "lithtest://cold/item?k=42");
      assert.equal(JSON.parse(waitLog(afterPrefix("cold2 "), "cold2")), "lithtest://cold/item?k=42", "unacked cold-start link replays on re-subscribe");

      // 2. Warm-start delivery via onNewIntent while LapisActivity is already running
      waitLog(ls => ls.includes("ready_warm") || undefined, "ready_warm");
      const warmStart = adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", "lithtest://warm/next");
      assert.equal(warmStart.status, 0, warmStart.stderr);
      assert.equal(JSON.parse(waitLog(afterPrefix("warm "), "warm")), "lithtest://warm/next");

      // 3. ACTION_VIEW with content:// URI + --grant-read-uri-permission ("Open with this app") → openItems streams the exact bytes
      waitLog(ls => ls.includes("ready_open") || undefined, "ready_open");
      const sendItem = adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", mediaUri, "-t", "text/plain",
        "-n", `${appId}/lith.lapis.LapisActivity`, "--grant-read-uri-permission");
      assert.equal(sendItem.status, 0, sendItem.stderr);
      const opened = JSON.parse(waitLog(afterPrefix("opened "), "opened"));
      assert.equal(opened.count, 1);
      assert.match(opened.name, /lith-open-e2e/);
      assert.equal(opened.mime, "text/plain");
      assert.equal(opened.text, "hello from openItems");
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      if (mediaUri) adb("shell", "content", "delete", "--uri", mediaUri);
      stopApp(appId);
      built.cleanup();
    }
  });

  test(`a lith APK handles singleTask activation handoff and native AlertDialog alert/confirm (${mode})`, { skip }, async () => {
    const appId = `${APP}.dialog`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/single-dialog-main.ts"), appId, name: "E2EAppDialog", mode });
    try {
      installAndStart(built.apk, appId);
      assert.equal(JSON.parse(waitLog(afterPrefix("primary "), "primary")), true);
      // Verify singleTask in compiled APK manifest via dumpsys activity (launchMode=2)
      const actDump = shell("dumpsys", "activity", "activities");
      assert.match(actDump, new RegExp(`${appId.replace(/\./g, "\\.")}/lith\\.lapis\\.LapisActivity`), "LapisActivity running in ActivityTaskManager");
      const manifestXml = shell("dumpsys", "activity", "a", appId);
      assert.match(manifestXml, /launchMode=2|SINGLE_TASK/, `LapisActivity runs with launchMode=singleTask (${manifestXml.slice(0, 400)})`);

      // 1. Deliver second activation via am start -> onNewIntent
      waitLog(ls => ls.includes("ready_activation") || undefined, "ready_activation");
      const second = adb("shell", "am", "start", "-n", `${appId}/lith.lapis.LapisActivity`, "--es", "lith.arg", "second-launch-42");
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("activation "), "activation")), ["second-launch-42"]);

      // 2. alert() AlertDialog
      waitLog(ls => ls.includes("showing_alert") || undefined, "showing_alert");
      const alertNode = findUiCenter(/<node[^>]*text="Test Alert Message"[^>]*>/);
      assert.ok(alertNode, "native AlertDialog displayed Test Alert Message");
      const ok1 = findUiCenter(/<node[^>]*resource-id="android:id\/button1"[^>]*>/);
      assert.ok(ok1, "AlertDialog OK button visible");
      adb("shell", "input", "tap", String(ok1.x), String(ok1.y));
      waitLog(ls => ls.includes("alert_done") || undefined, "alert_done");

      // 3. confirm() -> OK (true)
      waitLog(ls => ls.includes("showing_confirm_ok") || undefined, "showing_confirm_ok");
      assert.ok(findUiCenter(/<node[^>]*text="Test Confirm OK\?"[^>]*>/), "confirm dialog message displayed");
      const ok2 = findUiCenter(/<node[^>]*resource-id="android:id\/button1"[^>]*>/);
      assert.ok(ok2, "confirm OK button visible");
      adb("shell", "input", "tap", String(ok2.x), String(ok2.y));
      assert.equal(JSON.parse(waitLog(afterPrefix("confirm_ok "), "confirm_ok")), true);

      // 4. confirm() -> Cancel (false)
      waitLog(ls => ls.includes("showing_confirm_cancel") || undefined, "showing_confirm_cancel");
      assert.ok(findUiCenter(/<node[^>]*text="Test Confirm Cancel\?"[^>]*>/), "second confirm dialog message displayed");
      const cancelBtn = findUiCenter(/<node[^>]*resource-id="android:id\/button2"[^>]*>/);
      assert.ok(cancelBtn, "confirm Cancel button visible");
      adb("shell", "input", "tap", String(cancelBtn.x), String(cancelBtn.y));
      assert.equal(JSON.parse(waitLog(afterPrefix("confirm_cancel "), "confirm_cancel")), false);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(appId);
      built.cleanup();
    }
  });
}
