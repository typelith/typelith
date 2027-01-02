// @lapisui/sensors on Android: end to end on the emulator. test/android/sensors-main.ts is built into
// a signed APK (dev and release) and started; `settings put system user_rotation` turns the real display (WindowManagerService is the
// ground truth: `dumpsys window displays` mCurrentRotation) and watchOrientation() must follow. The IMU opens and the pedometer are
// NOT_IMPLEMENTED (typed, asserted); `adb emu sensor set acceleration` can drive the emulator's accelerometer once they are implemented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, answerPermission, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2esensors";
const skip = skipReason();

const platformRotation = () => Number(/mCurrentRotation=ROTATION_(\d+)/.exec(shell("dumpsys", "window", "displays"))?.[1]) / 90;
const NAMES = ["portrait-primary", "landscape-primary", "portrait-secondary", "landscape-secondary"];

for (const mode of ["dev", "release"]) {
  test(`a lith APK reads real IMU sensors (adb emu sensor set) and display rotation through @lapisui/sensors (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/sensors-main.ts"), appId: APP, name: "E2ESensors", mode });
    const saved = { auto: shell("settings", "get", "system", "accelerometer_rotation").trim(), user: shell("settings", "get", "system", "user_rotation").trim() };
    try {
      adb("shell", "settings", "put", "system", "accelerometer_rotation", "0");
      adb("shell", "settings", "put", "system", "user_rotation", "0");
      adb("uninstall", APP);
      installAndStart(built.apk, APP);
      answerPermission(true);
      assert.match(waitLog(afterPrefix("pedometer "), "pedometer", { seconds: 40 }), /^(ok|waiting for a step|HARDWARE_UNAVAILABLE)$/);
      assert.match(shell("dumpsys", "package", APP), /ACTIVITY_RECOGNITION: granted=true/);

      // Drive real emulator accelerometer via `adb emu sensor set acceleration`
      waitLog(ls => ls.includes("ready_accel") || undefined, "ready_accel");
      const setAcc = adb("emu", "sensor", "set", "acceleration", "1.5:2.5:9.5");
      assert.equal(setAcc.status, 0, setAcc.stderr);
      const acc = JSON.parse(waitLog(afterPrefix("accel "), "accel"));
      assert.equal(acc.ts, true);
      assert.ok(Math.abs(acc.x - 1.5) < 0.25 && Math.abs(acc.y - 2.5) < 0.25 && Math.abs(acc.z - 9.5) < 0.25, `unexpected accel ${JSON.stringify(acc)}`);

      // Drive real emulator gyroscope via `adb emu sensor set gyroscope`
      waitLog(ls => ls.includes("ready_gyro") || undefined, "ready_gyro");
      const setGyro = adb("emu", "sensor", "set", "gyroscope", "0.25:-0.5:0.75");
      assert.equal(setGyro.status, 0, setGyro.stderr);
      const gyro = JSON.parse(waitLog(afterPrefix("gyro "), "gyro"));
      assert.equal(gyro.ts, true);
      assert.ok(Math.abs(gyro.x - 0.25) < 0.15 && Math.abs(gyro.y + 0.5) < 0.15 && Math.abs(gyro.z - 0.75) < 0.15, `unexpected gyro ${JSON.stringify(gyro)}`);

      // Attitude unit quaternion
      const att = JSON.parse(waitLog(afterPrefix("attitude "), "attitude"));
      assert.equal(att.ts, true);
      assert.ok(Math.abs(att.norm - 1) < 0.05, `expected unit quaternion norm ~1, got ${att.norm}`);

      assert.equal(waitLog(afterPrefix("orientation "), "the first orientation"), NAMES[platformRotation()]);
      for (const rotation of [1, 2, 3, 0]) {
        adb("shell", "settings", "put", "system", "user_rotation", String(rotation));
        let seen = 0;
        for (let i = 0; i < 40 && (seen = platformRotation()) !== rotation; i++) shell("sleep", "0.5");
        assert.equal(seen, rotation, "WindowManagerService turned the display (mCurrentRotation)");
        waitLog(ls => ls.filter(l => l.startsWith("orientation ")).at(-1) === `orientation ${NAMES[rotation]}` || undefined, `orientation ${NAMES[rotation]}`);
      }
    } finally {
      adb("emu", "sensor", "set", "acceleration", "0:9.77622:0.813417");
      adb("emu", "sensor", "set", "gyroscope", "0:0:0");
      adb("shell", "settings", "put", "system", "user_rotation", saved.user === "null" ? "0" : saved.user);
      adb("shell", "settings", "put", "system", "accelerometer_rotation", saved.auto === "null" ? "1" : saved.auto);
      stopApp(APP);
      built.cleanup();
    }
  });
}
