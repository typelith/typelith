// @lapisui/browser on Android: the pure mapping, then end to end on the emulator. test/android/browser-main.ts is built
// into a signed APK (dev and release) and started; it opens a URL through openInApp. The platform's ActivityTaskManager is the ground
// truth: the resumed activity and the VIEW intent it was started with (`dumpsys activity`). The AOSP emulator image has no Custom Tabs
// provider, so the app takes the `fallback: "external"` path and the system's default browser (WebView Shell) opens the URL. A Custom
// Tabs provider (Chrome) is not on the image: the "in-app" path is not exercised here (NOT RUN: it needs an image with Chrome).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { colorOf, validateState } from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, installAndStart, logLines, shell, skipReason, stopApp, waitLog, registerDriftTest } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebrowser";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("CSS colors and OAuth state validation", () => {
  assert.equal(colorOf("#336699"), 0xff336699 | 0);
  assert.equal(colorOf("#fff"), -1);
  assert.equal(colorOf("#000"), 0xff000000 | 0);
  assert.throws(() => colorOf("red"), { code: "UNSUPPORTED_OPTION" });
  assert.equal(validateState("lithauth://callback?code=1&state=abc", "abc"), true);
  assert.equal(validateState("lithauth://callback?code=1&state=wrong", "abc"), false);
  assert.equal(validateState("lithauth://callback?state=abc&state=abc", "abc"), false);
});

for (const mode of ["dev", "release"]) {
  test(`a lith APK opens a URL in the system browser through @lapisui/browser (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/browser-main.ts"), appId: APP, name: "E2EBrowser", mode });
    try {
      installAndStart(built.apk, APP, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("refused "), "refused")),
        { scheme: "UNSUPPORTED_OPTION", garbage: "UNSUPPORTED_OPTION", noFallback: "UNSUPPORTED_OS", color: "UNSUPPORTED_OPTION" }, "typed errors, nothing was opened");
      assert.equal(JSON.parse(waitLog(afterPrefix("opened "), "opened")), "external");
      waitLog(ls => ls.includes("done") || undefined, "done");
      // ActivityTaskManager: the resumed activity is the default browser and it holds the VIEW intent for the exact URL
      let resumed = "";
      for (let i = 0; i < 20 && !resumed.includes("webview_shell"); i++) {
        resumed = /topResumedActivity=ActivityRecord\{[^}]*\}|ResumedActivity: ActivityRecord\{[^}]*\}/.exec(shell("dumpsys", "activity", "activities"))?.[0] ?? "";
        if (!resumed.includes("webview_shell")) shell("sleep", "0.5");
      }
      assert.match(resumed, /org\.chromium\.webview_shell/, `the system browser is in front (${resumed})`);
      const activities = shell("dumpsys", "activity", "activities");
      assert.match(activities, /act=android\.intent\.action\.VIEW dat=https:\/\/example\.com\/lith-e2e\?x=1&y=%C3%A4/, "the VIEW intent carries the exact (percent-encoded) URL");
      assert.doesNotMatch(activities, /lith-e2e-no-fallback|alert\(1\)/, "the refused URLs were never started");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(APP);
      shell("am", "force-stop", "org.chromium.webview_shell");
      built.cleanup();
    }
  });

  test(`a lith APK completes openAuthSession (fixed custom-scheme and loopback 127.0.0.1) (${mode})`, { skip }, async () => {
    const appId = `${APP}.auth`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/auth-main.ts"), appId, name: "E2EBrowserAuth", mode, schemes: ["lithauth"] });
    try {
      installAndStart(built.apk, appId, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });
      assert.equal(JSON.parse(waitLog(afterPrefix("ephemeral "), "ephemeral")), "UNSUPPORTED_OPTION");

      // 1. Fixed scheme redirect: verify browser opened, then fire deep-link callback via am start
      waitLog(ls => ls.includes("ready_fixed") || undefined, "ready_fixed");
      let sawBrowser = false;
      for (let i = 0; i < 20 && !sawBrowser; i++) {
        sawBrowser = shell("dumpsys", "activity", "activities").includes("org.chromium.webview_shell");
        if (!sawBrowser) shell("sleep", "0.5");
      }
      assert.ok(sawBrowser, "system browser launched for openAuthSession fixed redirect");
      const cb = adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", "'lithauth://callback?code=ok123&state=st-fixed-1'");
      assert.equal(cb.status, 0, cb.stderr);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("fixed "), "fixed")), {
        status: "success",
        url: "lithauth://callback?code=ok123&state=st-fixed-1",
      });

      // 2. Loopback redirect: browser loads http://127.0.0.1:<port>/oauth/cb?code=lb-ok&state=st-loop-2 directly from lith:http!
      const lbUri = waitLog(afterPrefix("loopback_uri "), "loopback_uri");
      assert.match(lbUri, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/cb$/);
      const lb = JSON.parse(waitLog(afterPrefix("loopback "), "loopback"));
      assert.equal(lb.result.status, "success");
      assert.match(lb.result.url, /\/oauth\/cb\?code=lb-ok&state=st-loop-2$/);

      assert.deepEqual(JSON.parse(waitLog(afterPrefix("cancelled "), "cancelled")), { status: "cancelled" });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(appId);
      shell("am", "force-stop", "org.chromium.webview_shell");
      built.cleanup();
    }
  });
}

test("a sign-in whose Worker is terminated frees its redirect, and the late answer to it reaches nobody", { skip }, async () => {
  const appId = `${APP}.owner`;
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/auth-owner-main.ts"), appId, name: "E2EBrowserOwner", mode: "release", schemes: ["lithauth"],
    extraFiles: { "auth-worker.ts": readFileSync(join(PKG, "test/android/auth-worker.ts"), "utf8") } });
  try {
    installAndStart(built.apk, appId);
    assert.equal(waitLog(afterPrefix("worker "), "the Worker's sign-in"), "waiting");
    assert.equal(waitLog(afterPrefix("beside it "), "a second sign-in"), "UNSUPPORTED_OPTION");
    assert.equal(waitLog(afterPrefix("after it "), "a sign-in after the Worker"), "waits");
    const answer = state => `am start -a android.intent.action.VIEW -d 'lithauth://callback?code=1&state=${state}'`;
    // The late answer brings the application to the front, longer than a return without an answer may take: that is not the user giving up
    shell(answer("of-the-worker"));
    shell("sleep", "3");
    assert.ok(!logLines().some(l => l.startsWith("mine ")), "the program's sign-in still waits: " + logLines().at(-1));
    assert.match(shell("dumpsys", "activity", "activities"), new RegExp(`topResumedActivity=.*${appId}/`), "the application is in front");
    shell(answer("of-the-program"));
    assert.deepEqual(JSON.parse(waitLog(afterPrefix("mine "), "the program's sign-in")), { status: "success", url: "lithauth://callback?code=1&state=of-the-program" });
    waitLog(ls => ls.includes("second waiting") || undefined, "the second Worker's sign-in");
    shell(answer("of-the-second"));
    waitLog(ls => ls.includes("ready") || undefined, "a sign-in after the second Worker");
    assert.ok(logLines().includes(`second ${JSON.stringify({ status: "success", url: "lithauth://callback?code=1&state=of-the-second" })}`));
    shell(answer("last"));
    assert.equal(JSON.parse(waitLog(afterPrefix("last "), "the last sign-in")).status, "success");
    waitLog(ls => ls.includes("done") || undefined, "done");
    shell("sleep", "1");
    assert.deepEqual(logLines().filter(l => l.startsWith("router ")), [], "an answer to a sign-in is no link to open");
  } finally {
    shell("input", "keyevent", "KEYCODE_HOME");
    stopApp(appId);
    shell("am", "force-stop", "org.chromium.webview_shell");
    built.cleanup();
  }
});
