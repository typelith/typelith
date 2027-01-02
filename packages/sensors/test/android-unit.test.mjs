// @lapisui/sensors on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { orientationOf } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("display rotations map onto the contract's orientations", () => {
  assert.deepEqual([0, 1, 2, 3, 4, -1].map(r => orientationOf(r)), ["portrait-primary", "landscape-primary", "portrait-secondary", "landscape-secondary", null, null]);
  // a tablet that is landscape by nature: the same turns, one name further on
  assert.deepEqual([0, 1, 2, 3].map(r => orientationOf(r, true)), ["landscape-primary", "portrait-secondary", "landscape-secondary", "portrait-primary"]);
});

test("watchOrientation() removes abort listeners after each poll timer tick", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    const display = { getRotation: () => 0, getWidth: () => 1080, getHeight: () => 2400, close() {}, [Symbol.dispose]() {} };
    export class WindowManager {
      constructor() {}
      getDefaultDisplay() { return display; }
      close() {}
      [Symbol.dispose]() {}
    }
    export const systemService = () => ({ as: () => ({}), close() {}, [Symbol.dispose]() {} });
    export const ensurePermissions = async () => {};
    export const Handler = {}, HandlerThread = {}, Sensor = {}, SensorEventListener = {}, SensorManager = {};
  `);
  let added = 0;
  let removed = 0;
  let ticks = 0;
  const enoughTicks = Promise.withResolvers();
  const origAdd = AbortSignal.prototype.addEventListener;
  const origRemove = AbortSignal.prototype.removeEventListener;
  const origSetTimeout = globalThis.setTimeout;
  AbortSignal.prototype.addEventListener = function (...args) {
    if (args[0] === "abort") added++;
    return origAdd.apply(this, args);
  };
  AbortSignal.prototype.removeEventListener = function (...args) {
    if (args[0] === "abort") removed++;
    return origRemove.apply(this, args);
  };
  globalThis.setTimeout = (fn, _ms, ...args) => origSetTimeout(() => {
    fn(...args);
    if (++ticks >= 5) enoughTicks.resolve();
  }, 0);
  try {
    const feed = host.watchOrientation();
    const it = feed[Symbol.asyncIterator]();
    const first = await it.next();
    assert.equal(first.value, "portrait-primary");
    await enoughTicks.promise;
    await feed.close();
    assert.ok(added >= 5, `expected >= 5 poll ticks, got ${added} adds`);
    // At most 1 listener may be consumed by abort itself (once: true); every earlier tick must have removed its listener.
    assert.ok(added - removed <= 1, `leaked abort listeners: added=${added}, removed=${removed}`);
  } finally {
    AbortSignal.prototype.addEventListener = origAdd;
    AbortSignal.prototype.removeEventListener = origRemove;
    globalThis.setTimeout = origSetTimeout;
  }
});

test("IMU sensor closes SensorEvent on each callback, computes quaternion w, and unregisters before closing handles", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=imu", import.meta.url), `
    export const order = [];
    export let registered;
    export const Sensor = { TYPE_ACCELEROMETER: 1, TYPE_GYROSCOPE: 4, TYPE_GAME_ROTATION_VECTOR: 15, TYPE_ROTATION_VECTOR: 11, TYPE_STEP_COUNTER: 19 };
    export const HandlerThread = {
      create: () => ({ setDaemon() {}, start() {}, async getLooper() { return { close() {}, [Symbol.dispose]() {} }; }, close() {}, [Symbol.dispose]() {} }),
    };
    export const Handler = { create: () => ({}) };
    export const SensorEventListener = {
      implement(methods) {
        registered = methods;
        return { close() { order.push("close-listener"); }, [Symbol.dispose]() { this.close(); } };
      },
    };
    export class SensorManager {
      static SENSOR_DELAY_GAME = 1;
      constructor() {}
      getDefaultSensor(t) { return t === 15 ? null : { getType: () => 11, close() { order.push("close-sensor"); }, [Symbol.dispose]() { this.close(); } }; }
      async registerListener() { order.push("register"); return true; }
      async unregisterListener() { order.push("unregister"); }
      close() { order.push("close-sm"); }
    }
    export const WindowManager = {};
    export const systemService = () => ({ as: () => ({}), close() {}, [Symbol.dispose]() {} });
    export const ensurePermissions = async () => {};
  `);
  const att = await host.openAttitude({ hz: 50 });
  const sample = { timestampNs: 0n, x: 0, y: 0, z: 0, w: 0 };
  assert.equal(att.readLatest(sample), false);
  let eventClosed = false;
  fixture.registered.onSensorChanged({ timestamp: 1234n, values: new Float32Array([0.5, 0.5, 0.5]), close() { eventClosed = true; }, [Symbol.dispose]() { this.close(); } });
  assert.equal(eventClosed, true);
  assert.equal(att.readLatest(sample), true);
  assert.equal(sample.timestampNs, 1234n);
  assert.ok(Math.abs(sample.w - 0.5) < 1e-6);
  await att.close();
  assert.equal(att.readLatest(sample), false);
  assert.deepEqual(fixture.order, ["register", "close-sensor", "unregister", "close-listener", "close-sm"]);
});

test("watchSteps throws PERMISSION_DENIED on the first read and not before; aborted signal ends orientation feed", async () => {
  const capTypes = new URL("../../lapis-capability-types/src/index.ts", import.meta.url).href;
  const { host } = await androidHost(new URL("../src/host/android.ts?test=perm", import.meta.url), `
    import { PlatformError } from ${JSON.stringify(capTypes)};
    const display = { getRotation: () => 0, getWidth: () => 1080, getHeight: () => 2400, close() {}, [Symbol.dispose]() {} };
    export class WindowManager {
      constructor() {}
      getDefaultDisplay() { return display; }
      close() {}
      [Symbol.dispose]() {}
    }
    export const systemService = () => ({ as: () => ({}), close() {}, [Symbol.dispose]() {} });
    export const ensurePermissions = async () => { throw new PlatformError("PERMISSION_DENIED"); };
    export const Handler = {}, HandlerThread = {}, Sensor = {}, SensorEventListener = {}, SensorManager = {};
  `);
  const steps = host.watchSteps();
  await assert.rejects(steps[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
  const caller = new AbortController();
  const it = host.watchOrientation({ signal: caller.signal })[Symbol.asyncIterator]();
  assert.equal((await it.next()).value, "portrait-primary");
  const pending = it.next();
  caller.abort();
  assert.equal((await pending).done, true);
});
