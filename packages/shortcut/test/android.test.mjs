// @lapisui/shortcut on Android: dev/release E2E with real KeyEvents, including typing while TS is busy for 2 s.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, afterPrefix, buildApk, installAndStart, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eshortcut";
const skip = skipReason();
const tool = name => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name) : name;

const PROBE_JAVA = `package test;
import android.app.Activity;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.View;
public final class KeyProbe {
    public static volatile boolean seenA;
    public static volatile boolean sawK;
    public static volatile long seenAAt;
    public static volatile long latencyMs = -1;
    public static long now() { return SystemClock.uptimeMillis(); }
    public static void attach(Activity a) {
        seenA = false; sawK = false; seenAAt = 0; latencyMs = -1;
        View v = new View(a) {
            @Override public boolean onKeyDown(int code, KeyEvent e) {
                if (code == KeyEvent.KEYCODE_A) {
                    seenA = true;
                    seenAAt = SystemClock.uptimeMillis();
                    latencyMs = seenAAt - e.getEventTime();
                } else if (code == KeyEvent.KEYCODE_K) {
                    sawK = true;
                }
                return true;
            }
        };
        v.setFocusable(true);
        v.setFocusableInTouchMode(true);
        a.setContentView(v);
        v.requestFocus();
    }
}
`;

let probeDir, probeJar;
before(() => {
  if (skip) return;
  probeDir = mkdtempSync(join(tmpdir(), "lith-shortcut-probe-"));
  const src = join(probeDir, "src/test"), classes = join(probeDir, "classes");
  mkdirSync(src, { recursive: true });
  mkdirSync(classes, { recursive: true });
  writeFileSync(join(src, "KeyProbe.java"), PROBE_JAVA);
  const androidJar = join(process.env.ANDROID_HOME, "platforms/android-29/android.jar");
  execFileSync(tool("javac"), ["--release", "8", "-cp", androidJar, "-d", classes, join(src, "KeyProbe.java")]);
  execFileSync(tool("jar"), ["cf", probeJar = join(probeDir, "probe.jar"), "-C", classes, "."]);
});
after(() => { if (probeDir) rmSync(probeDir, { recursive: true, force: true }); });

for (const mode of ["dev", "release"]) {
  test(`a lith APK dispatches real Android Ctrl+K KeyEvents through @lapisui/shortcut (${mode})`, { skip }, async () => {
    const built = await buildApk({
      pkgDir: PKG, mainTs: join(PKG, "test/android/shortcut-main.ts"), appId: APP, name: "E2EShortcut", mode,
      android: { jars: [probeJar] },
    });
    try {
      installAndStart(built.apk, APP);
      const reg = JSON.parse(waitLog(afterPrefix("registered "), "registered"));
      assert.deepEqual(reg, { globalErr: "UNSUPPORTED_OPTION", badErr: "UNSUPPORTED_OPTION", eff: "Ctrl+K" });

      // Inject real Android hardware Ctrl+K chord into LapisActivity.dispatchKeyEvent
      const key1 = adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_K");
      assert.equal(key1.status, 0, key1.stderr);
      const hit = JSON.parse(waitLog(afterPrefix("triggered "), "triggered"));
      assert.deepEqual(hit, { count: 1 });

      // While TS is busy for 2 s, a non-shortcut key must reach the view within 200 ms, and Ctrl+K must be taken.
      waitLog(ls => ls.includes("busy") || undefined, "busy");
      const keyA = adb("shell", "input", "keyevent", "KEYCODE_A");
      assert.equal(keyA.status, 0, keyA.stderr);
      const keyBusy = adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_K");
      assert.equal(keyBusy.status, 0, keyBusy.stderr);
      const busy = JSON.parse(waitLog(afterPrefix("busy_done "), "busy_done"));
      assert.equal(busy.seenA, true, `non-shortcut key A must reach the view: ${JSON.stringify(busy)}`);
      assert.ok(busy.latencyMs >= 0 && busy.latencyMs <= 200, `key A reached view in ${busy.latencyMs} ms (> 200 ms): ${JSON.stringify(busy)}`);
      assert.equal(busy.duringBusy, true, `key A arrived after the busy spin ended: ${JSON.stringify(busy)}`);
      assert.equal(busy.sawK, false, `shortcut Ctrl+K leaked to the view: ${JSON.stringify(busy)}`);
      assert.equal(busy.count, 2, `shortcut Ctrl+K taken during busy spin must still fire: ${JSON.stringify(busy)}`);

      const unreg = JSON.parse(waitLog(afterPrefix("unregistered "), "unregistered"));
      assert.deepEqual(unreg, { changesEnded: true });

      // Inject Ctrl+K again after unregister — handler must NOT fire
      const key2 = adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_K");
      assert.equal(key2.status, 0, key2.stderr);
      const after = JSON.parse(waitLog(afterPrefix("after_close "), "after_close"));
      assert.deepEqual(after, { count: 2 });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
