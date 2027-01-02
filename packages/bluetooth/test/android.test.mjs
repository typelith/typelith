// @lapisui/bluetooth on Android: dev/release E2E on virtual BT.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, answerPermission, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebluetooth";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK registers a real BLE scanner through @lapisui/bluetooth (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/bluetooth-main.ts"), appId: APP, name: "E2EBluetooth", mode });
    try {
      adb("uninstall", APP);
      installAndStart(built.apk, APP);
      answerPermission(true); // scan() asks

      waitLog(ls => ls.includes("scanning") || undefined, "scanning");
      // Ground truth in BluetoothManagerService: virtual BT is ON and our app registered an active BLE scanner
      const btDump = until(() => {
        const dump = shell("dumpsys", "bluetooth_manager");
        return /state: ON/.test(dump) && dump.includes(APP) ? dump : undefined;
      }, "dumpsys bluetooth_manager lists our package as active BLE scanner");
      assert.match(btDump, /state: ON/, "virtual Bluetooth adapter is ON");
      assert.match(btDump, new RegExp(APP.replace(/\./g, "\\.")), "dumpsys bluetooth_manager lists our package as active BLE scanner");

      waitLog(ls => ls.includes("stopped") || undefined, "stopped");
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
