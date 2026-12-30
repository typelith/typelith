// The system's back gesture on a real Android: it reaches the page with its progress, the page may decline it, and past the last
// page it is the system's again. Without android:enableOnBackInvokedCallback the gesture has no progress at all (AN-14).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apiLevel, appPid, buildApk, installAndStart, logLines, shell, skipReason, stopApp, until, waitLog } from "../../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APP = "dev.typelith.e2eback";
const GESTURES = "com.android.internal.systemui.navbar.gestural", BUTTONS = "com.android.internal.systemui.navbar.threebutton";
const skip = skipReason() || (apiLevel < 34 ? "NOT RUN: emulator below API 34 (progress of the back gesture)" : false);
const navigation = mode => { shell("cmd", "overlay", "enable-exclusive", "--category", mode); shell("sleep", "3"); };
let old;
before(() => { if (!skip) { old = /\[x\] .*navbar\.gestural\b/.test(shell("cmd", "overlay", "list")) ? GESTURES : BUTTONS; navigation(GESTURES); } });
after(() => { if (!skip) navigation(old); });

const [width, height] = skip ? [0, 0] : shell("wm", "size").match(/(\d+)x(\d+)/).slice(1).map(Number);
/** From the left edge to `far`, then to `end`, and up; one shell, so the moves are close together. */
function gesture(far, end, pause = () => {}) {
  const y = Math.round(height / 2), at = x => Math.round(x * width);
  const move = (from, to) => Array.from({ length: 8 }, (_, i) => `input motionevent MOVE ${at(from + (to - from) * (i + 1) / 8)} ${y}`).join(";");
  shell(`input motionevent DOWN 2 ${y};${move(0, far)}`);
  pause();
  shell(`${end === far ? "" : move(far, end) + ";"}input motionevent UP ${at(end)} ${y}`);
}

test("the page follows the back gesture, cancels, declines and closes; then Back leaves the program", { skip }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/back-main.tsx"), appId: APP, name: "E2EBack", mode: "release" });
  const events = () => logLines().filter(l => l !== "ready");
  const line = text => waitLog(ls => ls.includes(text) || undefined, text);
  try {
    installAndStart(built.apk, APP);
    line("ready");
    shell("sleep", "2");
    gesture(0.5, 0.01);
    line("cancel after progress");
    gesture(0.5, 0.5, () => {
      if (!process.env.LITH_SHOTS) return;
      mkdirSync(process.env.LITH_SHOTS, { recursive: true });
      writeFileSync(join(process.env.LITH_SHOTS, "back.png"), spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }).stdout);
    });
    line("declined after progress");
    const pid = appPid(APP);
    shell("input", "keyevent", "KEYCODE_BACK");
    line("closed after nothing"); // the key begins and commits without progress
    assert.deepEqual(events(), ["begin left", "cancel after progress", "begin left", "declined after progress", "begin left", "closed after nothing"]);
    assert.equal(appPid(APP), pid);
    gesture(0.5, 0.5);
    until(() => appPid(APP) === "" || undefined, "Back at the root ended the program");
  } finally {
    stopApp(APP);
    built.cleanup();
  }
});
