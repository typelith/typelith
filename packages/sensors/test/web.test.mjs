import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { openAccelerometer, openGyroscope, openAttitude, watchOrientation, watchSteps } from "../src/host/web.ts";

test("Generic Sensor preserves SI values, device axes and monotonic time", async () => {
  let stops = 0;
  globalThis.Accelerometer = globalThis.Gyroscope = globalThis.RelativeOrientationSensor = class extends EventTarget {
    constructor(options) {
      super();
      assert.deepEqual(options, { frequency: 120, referenceFrame: "device" });
    }
    start() {
      Object.assign(this, { timestamp: 1.5, x: 0, y: 0, z: 9.80665, quaternion: [0, 0, 0, 1] });
      this.dispatchEvent(new Event("activate"));
    }
    stop() { stops++; }
  };
  for (const open of [openAccelerometer, openGyroscope, openAttitude]) {
    const sensor = await open({ hz: 120 });
    const out = {};
    assert.equal(sensor.readLatest(out), true);
    assert.deepEqual(out, { timestampNs: 1500000n, x: 0, y: 0, ...(open === openAttitude ? { z: 0, w: 1 } : { z: 9.80665 }) });
    await sensor.close();
    await sensor[Symbol.asyncDispose]();
    assert.equal(sensor.readLatest(out), false);
  }
  assert.equal(stops, 3);
  const steps = watchSteps();
  await assert.rejects(steps[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
});

test("an incomplete quaternion leaves the last sample intact", async () => {
  globalThis.RelativeOrientationSensor = class extends EventTarget {
    start() {
      this.timestamp = 2;
      this.quaternion = [0, 1, 0];
      this.dispatchEvent(new Event("activate"));
    }
    stop() {}
  };
  await using sensor = await openAttitude();
  const out = { timestampNs: 1n, x: 1, y: 0, z: 0, w: 0 };
  assert.equal(sensor.readLatest(out), false);
  assert.deepEqual(out, { timestampNs: 1n, x: 1, y: 0, z: 0, w: 0 });
});

test("missing hardware and denied activation surface different errors", async () => {
  delete globalThis.Gyroscope;
  await assert.rejects(openGyroscope(), { code: "UNSUPPORTED_OS" });
  let stopped = false;
  globalThis.Gyroscope = class extends EventTarget {
    start() { this.dispatchEvent(Object.assign(new Event("error"), { error: new DOMException("", "NotAllowedError") })); }
    stop() { stopped = true; }
  };
  await assert.rejects(openGyroscope(), { code: "PERMISSION_DENIED" });
  assert.equal(stopped, true);
});

test("orientation is a live feed whose close or signal wakes a waiting reader", async () => {
  delete globalThis.screen;
  const missing = watchOrientation();
  await assert.rejects(missing[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });

  const orientation = Object.assign(new EventTarget(), { type: "portrait-primary" });
  globalThis.screen = { orientation };
  const feed = watchOrientation();
  const cursor = feed[Symbol.asyncIterator]();
  assert.equal((await cursor.next()).value, orientation.type);
  const next = cursor.next();
  await assert.rejects(feed[Symbol.asyncIterator]().next(), TypeError);
  orientation.type = "landscape-primary";
  orientation.dispatchEvent(new Event("change"));
  assert.equal((await next).value, orientation.type);
  const pending = cursor.next();
  await feed.close();
  assert.equal((await pending).done, true);
  assert.equal(getEventListeners(orientation, "change").length, 0);

  const caller = new AbortController();
  const bySignal = watchOrientation({ signal: caller.signal })[Symbol.asyncIterator]();
  assert.equal((await bySignal.next()).value, orientation.type);
  const waiting = bySignal.next();
  caller.abort();
  assert.equal((await waiting).done, true);
  assert.equal(getEventListeners(orientation, "change").length, 0);
});
