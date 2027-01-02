// @lapisui/bluetooth on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { GattEpochQueue } from "../src/host/android-map.ts";

const BT_STUB_BASE = `
  const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  export const Build_VERSION = { SDK_INT: 33 };
  export const application = () => ({});
  export const ensurePermissions = async () => {};
  export const BluetoothDevice = { TRANSPORT_LE: 2 };
  export const BluetoothGatt = { GATT_SUCCESS: 0 };
  export const BluetoothGattCharacteristic = { WRITE_TYPE_DEFAULT: 2 };
  export const BluetoothProfile = { STATE_CONNECTED: 2, STATE_DISCONNECTED: 0 };
  export const ScanSettings = { SCAN_MODE_LOW_LATENCY: 2 };
  export const ArrayList = { create: () => dispose({ items: [], add(x) { this.items.push(x); return true; } }) };
  export const ScanSettings_Builder = { create: () => dispose({ setScanMode() { return dispose({ build: () => dispose() }); }, build: () => dispose() }) };
  export const UUID = { fromString: s => dispose({ s }) };
  export class ScanResult {
    constructor(obj) { this._obj = obj; }
    getDevice() { return this._obj.device; }
    getScanRecord() { return this._obj.record ?? null; }
    close() {}
    [Symbol.dispose]() {}
  }
  export class BluetoothManager {
    constructor(svc) { this._svc = svc; }
    getAdapter() { return this._svc.getAdapter(); }
    close() {}
    [Symbol.dispose]() {}
  }
`;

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
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=uuid", import.meta.url), `
    ${BT_STUB_BASE}
    export const seenUuids = [];
    export const ParcelUuid = { fromString: s => { seenUuids.push(s); return dispose({ s }); } };
    export const ScanFilter_Builder = { create: () => dispose({ setServiceUuid() { return dispose({ build: () => dispose() }); }, build: () => dispose() }) };
    const scanner = dispose({ async startScan() {}, async stopScan() {} });
    const adapter = dispose({ isEnabled: () => true, getBluetoothLeScanner: () => scanner });
    export const systemService = () => dispose({ as: () => ({ getAdapter: () => adapter }) });
  `);
  const feed = host.scan({ services: ["180D", "0000180f-0000-1000-8000-00805f9b34fb"] });
  await new Promise(resolve => setImmediate(resolve));
  await feed.close();
  assert.deepEqual(fixture.seenUuids, ["0000180d-0000-1000-8000-00805f9b34fb", "0000180f-0000-1000-8000-00805f9b34fb"]);
});

test("BLE scan feed drains queued devices, throws error once, then returns done", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?test=r2-feed", import.meta.url), `
    ${BT_STUB_BASE}
    export const ParcelUuid = { fromString: s => dispose({ s }) };
    export const ScanFilter_Builder = { create: () => dispose({ setServiceUuid() { return dispose({ build: () => dispose() }); }, build: () => dispose() }) };
    const scanner = dispose({
      async startScan(_filters, _settings, cb) {
        const self = dispose();
        cb.def.methods.onScanResult.call(self, 1, {
          device: dispose({ getAddress: () => "AA:BB:CC:DD:EE:FF", getName: () => "Sensor" }),
        });
        cb.def.methods.onScanFailed.call(self, 2);
      },
      async stopScan() {},
    });
    const adapter = dispose({ isEnabled: () => true, getBluetoothLeScanner: () => scanner });
    export const systemService = () => dispose({ as: () => ({ getAdapter: () => adapter }) });
  `);
  const feed = host.scan();
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  assert.equal(first.done, false);
  assert.equal(first.value.id, "AA:BB:CC:DD:EE:FF");
  assert.equal(first.value.name, "Sensor");
  await assert.rejects(it.next(), { code: "HARDWARE_UNAVAILABLE" });
  assert.deepEqual(await it.next(), { done: true, value: undefined });
  await feed.close();
});

test("BLE scan maps SecurityException to PERMISSION_DENIED and other scan failures to HARDWARE_UNAVAILABLE", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=r2-err", import.meta.url), `
    ${BT_STUB_BASE}
    import { jni } from "lith:ffi";
    export const state = { err: null };
    export const ParcelUuid = { fromString: s => dispose({ s }) };
    export const ScanFilter_Builder = { create: () => dispose({ setServiceUuid() { return dispose({ build: () => dispose() }); }, build: () => dispose() }) };
    const scanner = dispose({
      async startScan() { if (state.err) throw state.err; },
      async stopScan() {},
    });
    const adapter = dispose({ isEnabled: () => true, getBluetoothLeScanner: () => scanner });
    export const systemService = () => dispose({ as: () => ({ getAdapter: () => adapter }) });
    export { jni };
  `);
  fixture.state.err = new fixture.jni.JavaException("java.lang.SecurityException", "missing BLUETOOTH_SCAN");
  const denied = host.scan();
  await assert.rejects(denied[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
  fixture.state.err = new fixture.jni.JavaException("java.lang.IllegalStateException", "BT not ready");
  const broken = host.scan();
  await assert.rejects(broken[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE", message: /BT not ready/ });
});

test("a scan stops by itself without a timeoutMs, and refuses one that is no duration before it starts", async t => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=timeout", import.meta.url), `
    ${BT_STUB_BASE}
    export const log = [];
    export const ParcelUuid = { fromString: s => dispose({ s }) };
    export const ScanFilter_Builder = { create: () => dispose({ setServiceUuid() { return dispose({ build: () => dispose() }); }, build: () => dispose() }) };
    const scanner = dispose({
      async startScan() { log.push("start"); },
      async stopScan() { log.push("stop"); },
    });
    const adapter = dispose({ isEnabled: () => true, getBluetoothLeScanner: () => scanner });
    export const systemService = () => dispose({ as: () => ({ getAdapter: () => adapter }) });
  `);
  const bad = host.scan({ timeoutMs: -1 });
  await assert.rejects(bad[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.log, []);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const feed = host.scan();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.log, ["start", "stop"]);
  await feed.close();

  const caller = new AbortController();
  const bySignal = host.scan({ signal: caller.signal });
  await new Promise(resolve => setImmediate(resolve));
  const waiting = bySignal[Symbol.asyncIterator]().next();
  caller.abort();
  assert.equal((await waiting).done, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.log, ["start", "stop", "start", "stop"]);
});
