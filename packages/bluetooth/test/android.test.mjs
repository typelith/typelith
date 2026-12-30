// @lapisui/bluetooth on Android: GattEpochQueue unit tests + drift check + dev/release E2E on virtual BT.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { GattEpochQueue } from "../src/host/android-map.ts";
import { adb, answerPermission, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ebluetooth";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("GattEpochQueue serializes operations, poisons on timeout, rejects queued work and ignores late callbacks", async () => {
  let closed = 0;
  const order = [];
  const q = new GattEpochQueue(40, () => { closed++; });

  const p1 = q.enqueue(() => { order.push("start1"); return undefined; });
  const p2 = q.enqueue(() => { order.push("start2"); return undefined; });
  assert.deepEqual(order, ["start1"], "second op waits until first completes");
  q.complete("v1");
  assert.equal(await p1, "v1");
  assert.deepEqual(order, ["start1", "start2"]);
  q.complete("v2");
  assert.equal(await p2, "v2");

  // Timeout poisons the epoch, calls onPoison (gatt.close), and rejects both in-flight and queued ops
  const p3 = q.enqueue(() => undefined);
  const p4 = q.enqueue(() => undefined);
  await assert.rejects(p3, { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(p4, { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(closed, 1);
  assert.equal(q.poisoned, true);
  q.complete("late-value"); // must be a no-op
  await assert.rejects(q.enqueue(() => undefined), { code: "HARDWARE_UNAVAILABLE" });
});

test("an operation that cannot start fails alone: the next one runs and the connection stays open", async () => {
  let closed = 0;
  const q = new GattEpochQueue(40, () => { closed++; });
  const first = q.enqueue(() => undefined);
  const bad = q.enqueue(() => { throw new Error("Invalid UUID string: xyz"); });
  const next = q.enqueue(() => undefined);
  q.complete("one");
  assert.equal(await first, "one");
  await assert.rejects(bad, /Invalid UUID string/);
  q.complete("two");
  assert.equal(await next, "two");
  assert.equal(closed, 0);
});

test("scan() gives Android full service UUIDs for short ones", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?test=uuid", import.meta.url), `
    export const Build_VERSION = { SDK_INT: () => 33 };
    export const applicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {}, LapisBluetooth = { startScan(_app, services) { globalThis.__e2eServices = [...services]; return 1; }, stopScan() {} };
  `);
  await (await host.scan({ services: ["180D", "0000180f-0000-1000-8000-00805f9b34fb"] })).close();
  assert.deepEqual(globalThis.__e2eServices, ["0000180d-0000-1000-8000-00805f9b34fb", "0000180f-0000-1000-8000-00805f9b34fb"]);
  delete globalThis.__e2eServices;
});

for (const mode of ["dev", "release"]) {
  test(`a lith APK registers a real BLE scanner through @lapisui/bluetooth (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/bluetooth-main.ts"), appId: APP, name: "E2EBluetooth", mode });
    try {
      adb("uninstall", APP);
      installAndStart(built.apk, APP);
      answerPermission(true); // scan() asks

      waitLog(ls => ls.includes("scanning") || undefined, "scanning");
      // Ground truth in BluetoothManagerService: virtual BT is ON and our app registered an active BLE scanner
      const btDump = shell("dumpsys", "bluetooth_manager");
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

test("BLE scan feed drains queued devices, throws error once, then returns done", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?test=r2-feed", import.meta.url), `
    export const Build_VERSION = { SDK_INT: () => 33 };
    export const applicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {}, LapisBluetooth = {
      startScan(_app, _services, cb) {
        cb(0, "AA:BB:CC:DD:EE:FF", "Sensor");
        cb(1, "HARDWARE_UNAVAILABLE", "adapter turned off");
        return 1;
      },
      stopScan() {},
    };
  `);
  const feed = await host.scan();
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  assert.equal(first.done, false);
  assert.equal(first.value.id, "AA:BB:CC:DD:EE:FF");
  assert.equal(first.value.name, "Sensor");
  await assert.rejects(it.next(), { code: "HARDWARE_UNAVAILABLE" });
  assert.deepEqual(await it.next(), { done: true, value: undefined });
  await feed.close();
});

test("BLE scan keeps its package-specific error allowlist (maps CORRUPT to INTERNAL)", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?test=r2-allow", import.meta.url), `
    export const Build_VERSION = { SDK_INT: () => 33 };
    export const applicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {}, LapisBluetooth = {
      startScan(_app, _services, cb) {
        cb(1, "CORRUPT", "not in ble allowlist");
        return 1;
      },
      stopScan() {},
    };
  `);
  const feed = await host.scan();
  await assert.rejects(feed[Symbol.asyncIterator]().next(), e => e.code === "INTERNAL" && e.message === "not in ble allowlist");
  await feed.close();
});

test("a scan stops by itself without a timeoutMs, and refuses one that is no duration before it starts", async t => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=timeout", import.meta.url), `
    export const log = [];
    export const Build_VERSION = { SDK_INT: () => 33 };
    export const applicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {}, LapisBluetooth = { startScan() { log.push("start"); return 1; }, stopScan() { log.push("stop"); } };
  `);
  await assert.rejects(host.scan({ timeoutMs: -1 }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.log, []);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const feed = await host.scan();
  t.mock.timers.tick(10_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.log, ["start", "stop"]);
  await feed.close();
});
