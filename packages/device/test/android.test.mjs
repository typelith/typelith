// @lapisui/device/power on Android: end to end on a real device.
//   e2e: test/android/power-main.ts is built into a signed APK with `lith build --apk` (dev and release), installed with adb,
//   started, and what it logs through android.util.Log (tag LithE2E, over the real JNI bridge) must equal what the platform says:
//   `dumpsys battery set …` feeds the real BatteryService (the sticky ACTION_BATTERY_CHANGED broadcast and, for watch, a woven
//   BroadcastReceiver carry it to the app), `cmd thermalservice override-status` the real ThermalManagerService (PowerManager
//   thermal status through the `--cast`ed getSystemService), `dumpsys window` shows the window keeping the screen on during keepAwake. Needs adb, an Android *emulator* (ANDROID_SERIAL=emulator-…; a physical device is never touched unless
//   LITH_ANDROID_TEST_ALLOW_DEVICE=1) and a toolchain prefix with the Android liblith. Otherwise NOT RUN with the reason, never passed.
//   Setup: source tools/platform-env/android-env.sh; bash tools/platform-env/android-emu.sh start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { statusOf } from "../src/host/network/android-map.ts";
import { adb, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const skip = skipReason();

/** Ground truth: what BatteryService itself reports (`dumpsys battery`). */
function platformBattery() {
  const text = shell("dumpsys", "battery");
  const num = (name) => Number(new RegExp(`^\\s*${name}: (\\d+)`, "m").exec(text)?.[1]);
  return { level: num("level"), scale: num("scale"), status: num("status") };
}
/** Ground truth: ThermalManagerService's status (0..6), as `Thermal Status: n`. */
const platformThermal = () => Number(/^Thermal Status: (\d+)/m.exec(shell("dumpsys", "thermalservice"))?.[1]);
const THERMAL = ["nominal", "fair", "fair", "serious", "critical", "critical", "critical"];
const expected = (battery, thermal) => ({ batteryLevel: battery.level / battery.scale, charging: battery.status === 2 || battery.status === 5, thermal: THERMAL[thermal] });
const keepsScreenOn = () => /mHoldScreenWindow=Window\{[^}]*dev\.typelith/.test(shell("dumpsys", "window"));

const POWER_APP = "dev.typelith.e2epower";
const NET_APP = "dev.typelith.e2enet";

for (const mode of ["dev", "release"]) {
  test(`a lith APK drives @lapisui/device/power on the real Android services (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/power-main.ts"), appId: POWER_APP, name: "E2EPower", mode });
    try {
      installAndStart(built.apk, POWER_APP, { before: () => {
        adb("shell", "dumpsys", "battery", "unplug");
        adb("shell", "dumpsys", "battery", "set", "level", "42");
        adb("shell", "dumpsys", "battery", "set", "status", "3");
        adb("shell", "cmd", "thermalservice", "override-status", "3");
      } });
      assert.doesNotMatch(shell("dumpsys", "package", POWER_APP), /ACCESS_NETWORK_STATE/, "/power asks for no permission");
      const truth = platformBattery();
      assert.deepEqual([truth.level, truth.status, platformThermal()], [42, 3, 3], "the platform took the battery and thermal state");
      // status(): the sticky broadcast + PowerManager.getCurrentThermalStatus
      const status = JSON.parse(waitLog(afterPrefix("power "), "power"));
      assert.deepEqual(status, expected(truth, 3));
      assert.equal(status.thermal, "serious");
      // watch(): the first snapshot is the sticky one, then one per broadcast the BatteryService sends
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("watch "), "the first watch snapshot")), expected(truth, 3));
      // keepAwake(): the window manager keeps the screen on
      waitLog(ls => ls.includes("awake held") || undefined, "awake held");
      until(() => keepsScreenOn() || undefined, "the window manager holds the screen on for the application"); // once its window shows
      // a new battery state and a new thermal state: the feed delivers the new snapshot
      adb("shell", "cmd", "thermalservice", "override-status", "4");
      adb("shell", "dumpsys", "battery", "set", "ac", "1");
      adb("shell", "dumpsys", "battery", "set", "level", "77");
      adb("shell", "dumpsys", "battery", "set", "status", "2");
      const now = platformBattery();
      assert.deepEqual([now.level, now.status, platformThermal()], [77, 2, 4]);
      const changed = waitLog(ls => ls.filter(l => l.startsWith("watch ")).map(l => JSON.parse(l.slice(6)))
        .find(w => w.batteryLevel === 0.77 && w.charging === true && w.thermal === "critical"), "a watch snapshot at 77 % charging, thermal critical");
      assert.deepEqual(changed, expected(now, 4));
      assert.ok(keepsScreenOn(), "still held");
      // 13 % tells the program to release the lock
      adb("shell", "dumpsys", "battery", "set", "level", "13");
      assert.equal(waitLog(ls => ls.find(l => l.startsWith("awake released ")), "awake released"), "awake released closed");
      waitLog(ls => ls.includes("done") || undefined, "done");
      until(() => !keepsScreenOn() || undefined, "the screen may turn off again");
    } finally {
      adb("shell", "cmd", "thermalservice", "reset");
      adb("shell", "dumpsys", "battery", "reset");
      stopApp(POWER_APP);
      built.cleanup();
    }
  });
}

test("the screen may turn off again when the Worker that kept it on has ended", { skip }, async () => {
  const id = "dev.typelith.e2ewake", SEEN = "/data/local/tmp/lith-wake-seen";
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/wake-main.ts"), appId: id, name: "E2EWake", mode: "release",
    extraFiles: { "wake-worker.ts": readFileSync(join(PKG, "test/android/wake-worker.ts"), "utf8") } });
  try {
    installAndStart(built.apk, id, { before: () => shell("rm", "-f", SEEN) });
    waitLog(ls => ls.includes("held") || undefined, "held");
    until(() => keepsScreenOn() || undefined, "the window manager holds the screen on for the application");
    shell("touch", SEEN);
    waitLog(ls => ls.includes("ended") || undefined, "ended");
    until(() => !keepsScreenOn() || undefined, "the screen may turn off again");
  } finally {
    shell("rm", "-f", SEEN);
    stopApp(id);
    built.cleanup();
  }
});

/** Ground truth: ConnectivityService's default network, from `dumpsys connectivity`: null (none) or its capability names. */
function platformNetwork() {
  const text = shell("dumpsys", "connectivity");
  const id = /^Active default network: (\S+)/m.exec(text)?.[1];
  if (id === undefined || id === "none") return null;
  const line = text.split("\n").find(l => l.includes(`NetworkAgentInfo{network{${id}}`));
  const caps = new Set((/Capabilities: ([A-Z_&]+)/.exec(line ?? "")?.[1] ?? "").split("&"));
  return { internet: caps.has("INTERNET"), validated: caps.has("VALIDATED"), captive: caps.has("CAPTIVE_PORTAL"), notMetered: caps.has("NOT_METERED") };
}
const expectedNetwork = (n) => statusOf(n);

for (const mode of ["dev", "release"]) {
  test(`a lith APK reads the real ConnectivityService through @lapisui/device/network (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/network-main.ts"), appId: NET_APP, name: "E2ENet", mode });
    try {
      shell("cmd", "connectivity", "airplane-mode", "disable");
      installAndStart(built.apk, NET_APP);
      const truth = platformNetwork();
      assert.ok(truth !== null, "the emulator has a default network (adb shell dumpsys connectivity)");
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("net "), "net")), expectedNetwork(truth));
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("watch "), "the first watch snapshot")), expectedNetwork(truth));
      // From Wi-Fi to the mobile network and back: another name each time, and one line for each.
      const names = ls => ls.filter(l => l.startsWith("default ")).map(l => l.slice(8));
      const first = waitLog(ls => names(ls)[0], "the default network's name");
      shell("svc", "wifi", "disable");
      const mobile = waitLog(ls => names(ls).findLast(n => n !== first && n !== "null"), "the mobile network's name");
      shell("svc", "wifi", "enable");
      waitLog(ls => { const last = names(ls).at(-1); return last !== mobile && last !== "null" ? last : undefined; }, "the name of the Wi-Fi joined anew");
      const told = waitLog(ls => names(ls), "names");
      assert.ok(told.every((n, i) => n !== told[i + 1]), told.join(" "));
      // the network goes away: the callback's onLost → none
      // Between the Wi-Fi and the mobile network there was none for a moment as well: only what is told from here on counts.
      const seen = ls => ls.filter(l => l.startsWith("watch ")).map(l => l.slice(6)), before = waitLog(ls => seen(ls), "watch snapshots").length;
      shell("cmd", "connectivity", "airplane-mode", "enable");
      const gone = waitLog(ls => { const i = seen(ls).findIndex((s, n) => n >= before && JSON.parse(s).internet === "none"); return i < 0 ? undefined : i; }, "a watch snapshot with no network");
      assert.equal(platformNetwork(), null, "dumpsys connectivity: no default network");
      // and comes back: onCapabilitiesChanged of the new default network
      shell("cmd", "connectivity", "airplane-mode", "disable");
      let back;
      for (let i = 0; i < 60 && (back = platformNetwork()) === null; i++) spawnSync("sleep", ["0.5"]);
      assert.ok(back !== null, "the platform brought the network back");
      waitLog(ls => seen(ls).slice(gone + 1).find(s => s === JSON.stringify(expectedNetwork(back))), "the network back");
    } finally {
      shell("cmd", "connectivity", "airplane-mode", "disable");
      stopApp(NET_APP);
      built.cleanup();
    }
  });
}
