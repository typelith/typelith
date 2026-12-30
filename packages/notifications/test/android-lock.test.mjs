// `authenticationRequired` on a locked Android device: the test sets a PIN, presses the buttons on the lock screen and enters the PIN or gives up.
// A PIN that the emulator already has (1234) is taken off for the first part and set again; fingerprints go with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, apiLevel, appPid, buildApk, findUiCenter, installAndStart, launch, logLines, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { findInNotice, screenshot, tap } from "./android-ui.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2elock", PIN = "1234"; // the PIN of ensureEmulatorFingerprint
const SHOWN = ["lock_screen_show_notifications", "lock_screen_allow_private_notifications"];

const locked = () => shell("dumpsys", "trust").includes("deviceLocked=1") || undefined;
const onLockScreen = () => /isKeyguardShowing=true/.test(shell("dumpsys", "window")) || undefined;
const pinPad = tries => findUiCenter(/<node[^>]*resource-id="com\.android\.systemui:id\/(?:pinEntry|keyguard_pin_view|key_enter)"[^>]*>/, tries);
const answers = () => logLines().filter(l => l.startsWith("interaction "));

function lock(state = locked) {
  shell("input", "keyevent", "KEYCODE_SLEEP");
  until(state, "the lock screen is up");
  shell("input", "keyevent", "KEYCODE_WAKEUP");
}
function enterPin() {
  shell("input", "text", PIN);
  shell("input", "keyevent", "KEYCODE_ENTER");
  until(() => !locked() || undefined, "the device is unlocked");
}
/** Presses the button of the notice on the lock screen, unfolding the notice first when it is folded. */
function press(title, button) {
  const pattern = new RegExp(`<node[^>]*text="${button}"[^>]*>`, "i");
  const at = findInNotice(title, pattern);
  screenshot(`lock-${title}-${button}`.replaceAll(" ", "-"));
  assert.ok(at, `${button} of "${title}" is on the lock screen`);
  assert.ok(onLockScreen());
  tap(at);
}

test("a button that requires authentication answers only after the unlock", { skip: skipReason() || (apiLevel < 31 ? "NOT RUN: emulator below API 31" : false) }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/lock-main.ts"), appId: APP, name: "E2ELock", mode: "release" });
  const before = SHOWN.map(key => shell("settings", "get", "secure", key).trim());
  const hadPin = /CredentialType: PIN/.test(shell("dumpsys", "lock_settings"));
  let noLockScreen = "false";
  try {
    if (hadPin) assert.match(shell("locksettings", "clear", "--old", PIN), /cleared/);
    noLockScreen = shell("locksettings", "get-disabled").trim();
    shell("locksettings", "set-disabled", "false"); // swipe to open
    for (const key of SHOWN) shell("settings", "put", "secure", key, "1");
    installAndStart(built.apk, APP, { before: () => {
      adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
      adb("shell", "appops", "set", APP, "SCHEDULE_EXACT_ALARM", "allow");
    } });
    waitLog(ls => ls.includes("ready") || undefined, "ready");
    assert.deepEqual(logLines().slice(0, 2), ["authentication true", "alarms true"]);

    // Without a PIN there is nothing to unlock.
    lock(onLockScreen);
    press("Shown question", "Allow");
    waitLog(ls => ls.includes("interaction shown allow") || undefined, "the button without a PIN");
    assert.match(shell("locksettings", "set-pin", PIN), /Pin set/);
    launch(APP); // with an empty log
    shell("cmd", "statusbar", "collapse");

    // Given up: nothing arrives, not even after an unlock for another reason.
    lock();
    press("Shown question", "Allow");
    assert.ok(pinPad(), "the PIN is asked for");
    screenshot("lock-pin");
    assert.deepEqual(answers(), []);
    shell("input", "keyevent", "KEYCODE_BACK");
    until(() => !pinPad(1) || undefined, "the PIN pad is gone");
    shell("wm", "dismiss-keyguard");
    assert.ok(pinPad(), "the PIN pad of an ordinary unlock");
    enterPin();
    shell("sleep", "3");
    assert.deepEqual(answers(), []);

    // An ordinary button answers from the lock screen: the presses above did reach the notice.
    lock();
    press("Shown question", "Later");
    waitLog(ls => ls.includes("interaction shown later") || undefined, "the ordinary button");
    assert.ok(locked());

    // With the PIN.
    press("Shown question", "Allow");
    assert.ok(pinPad(), "the PIN is asked for");
    assert.deepEqual(answers(), ["interaction shown later"]);
    enterPin();
    waitLog(ls => ls.includes("interaction shown allow") || undefined, "the button after the unlock");

    // A notice posted by Java.
    until(() => /tag=alarm/.test(shell("dumpsys", "notification", "--noredact").split("Archive:")[0]) || undefined, "the alarm has posted its notice");
    lock();
    press("Alarm question", "Allow");
    assert.ok(pinPad(), "the PIN is asked for");
    assert.equal(answers().length, 2);
    enterPin();
    waitLog(ls => ls.includes("interaction alarm allow") || undefined, "the alarm's button after the unlock");
    assert.equal(answers().length, 3);

    // The process is gone: the press is kept for the next start.
    shell("input", "keyevent", "KEYCODE_HOME");
    until(() => { shell("am", "kill", APP); return appPid(APP) === "" || undefined; }, "Android has ended the process");
    lock();
    press("Shown question", "Allow");
    assert.ok(pinPad(), "the PIN is asked for");
    assert.equal(appPid(APP), "", "nothing was sent before the unlock");
    enterPin();
    until(() => appPid(APP) !== "" || undefined, "the receiver has been started");
    launch(APP);
    assert.equal(waitLog(ls => ls.find(l => l.startsWith("interaction ")), "the kept press"), "interaction shown allow");
  } finally {
    stopApp(APP);
    shell("locksettings", "clear", "--old", PIN);
    shell("locksettings", "set-disabled", noLockScreen);
    if (hadPin) shell("locksettings", "set-pin", PIN);
    SHOWN.forEach((key, i) => { if (before[i] === "null") shell("settings", "delete", "secure", key); else shell("settings", "put", "secure", key, before[i]); });
    shell("input", "keyevent", "KEYCODE_WAKEUP");
    shell("wm", "dismiss-keyguard");
    built.cleanup();
  }
});
