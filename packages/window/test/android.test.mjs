// @lapisui/window on Android: drift check + dev/release E2E against WindowManager and the process list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, appPid, buildApk, installAndStart, launch, logLines, registerDriftTest, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ewindow";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

function windowSection(dump, activitySuffix) {
  const esc = activitySuffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`Window #\\d+ Window\\{[^}]*${esc}\\}:`).exec(dump);
  if (!m) return "";
  const rest = dump.slice(m.index);
  const next = rest.indexOf("\n  Window #", 10);
  return next > 0 ? rest.slice(0, next) : rest.slice(0, 3500);
}

const back = () => shell("input", "keyevent", "KEYCODE_BACK");
const waitLine = line => waitLog(ls => ls.includes(line) || undefined, line);
/** The window manager gives the Activity the focus. Whether the program was listening by then is a race it does not have to win. */
const focused = () => {
  until(() => shell("dumpsys", "window").split("\n").some(l => l.includes("mCurrentFocus=") && l.includes(APP)) || undefined, "the window has the focus");
  spawnSync("sleep", ["2"]);
};

for (const mode of ["dev", "release"]) {
  test(`title, capture protection, events and a declined close request through @lapisui/window (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/window-main.tsx"), appId: APP, name: "E2EWindow", mode });
    try {
      installAndStart(built.apk, APP);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("secure_on "), "secure_on")), { desktop: null, secure: "enforced" });
      // Ground truth: WindowManager reports FLAG_SECURE on LapisActivity
      const activity = () => windowSection(shell("dumpsys", "window", "windows"), `${APP}/lith.lapis.LapisActivity`);
      assert.match(activity(), /\bSECURE\b/);
      assert.match(shell("dumpsys", "activity", "activities"), /LithWindowTitle/);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("secure_off "), "secure_off")), { secure: "enforced" });
      const open = activity();
      assert.ok(open.length > 0);
      assert.doesNotMatch(open, /\bSECURE\b/);
      assert.equal(waitLog(afterPrefix("second_window "), "second_window"), "NOT_IMPLEMENTED");
      waitLine("guarded");
      const pid = appPid(APP);
      back();
      waitLine("asked 1 true");
      assert.equal(appPid(APP), pid);
      assert.ok(activity().length > 0, "the declined request left the window open");
      back();
      waitLine("asked 2 false");
      assert.equal(waitLog(afterPrefix("title after close "), "title after close"), "SYSTEM_POLICY");
      until(() => appPid(APP) === "" || undefined, "the process ended");
      assert.ok(logLines().includes("event closed"));
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

test("close() after a declined request closes the window and ends the program", { skip }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/confirm-main.tsx"), appId: APP, name: "E2EWindow", mode: "release" });
  try {
    installAndStart(built.apk, APP);
    waitLine("guarded");
    back();
    waitLine("asked");
    waitLine("closed");
    until(() => appPid(APP) === "" || undefined, "the process ended");
  } finally {
    stopApp(APP);
    built.cleanup();
  }
});

test("the background, the return and a rotation are one event each", { skip }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/events-main.tsx"), appId: APP, name: "E2EWindow", mode: "release" });
  const events = () => logLines().filter(l => l.startsWith("event ")).map(l => l.slice(6));
  /** What the program prints from `act` until 2 s after its first event. */
  const after = (act, what) => {
    adb("logcat", "-c");
    act();
    until(() => events().length > 0 || undefined, what);
    spawnSync("sleep", ["2"]);
    return events();
  };
  const rotate = to => () => shell("settings", "put", "system", "user_rotation", String(to));
  const auto = shell("settings", "get", "system", "accelerometer_rotation").trim();
  shell("settings", "put", "system", "accelerometer_rotation", "0");
  rotate(0)();
  try {
    installAndStart(built.apk, APP);
    waitLine("ready");
    focused();
    assert.ok(["", "focus"].includes(events().join()), "opened: " + events().join());
    assert.deepEqual(after(() => shell("input", "keyevent", "KEYCODE_HOME"), "the application went to the background"), ["blur"]);
    assert.deepEqual(after(() => launch(APP), "the application came back"), ["focus"]);
    assert.deepEqual(after(rotate(1), "the screen turned"), ["resize"]);
    assert.deepEqual(after(rotate(0), "the screen turned back"), ["resize"]);
  } finally {
    rotate(0)();
    shell("settings", "put", "system", "accelerometer_rotation", auto);
    stopApp(APP);
    built.cleanup();
  }
});
