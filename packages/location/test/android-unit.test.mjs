// @lapisui/location on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { permissionOf, providerPriority } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("permission mapping and provider priority", () => {
  assert.deepEqual(permissionOf(true, true, false), { state: "granted", scope: "foreground", accuracy: "full" });
  assert.deepEqual(permissionOf(false, true, false), { state: "granted", scope: "foreground", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, false), { state: "prompt", scope: "none", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, true), { state: "denied", scope: "none", accuracy: "reduced" });
  assert.deepEqual(providerPriority(true, true), ["gps", "network", "passive"]);
  assert.deepEqual(providerPriority(false, true), ["network", "gps", "passive"]);
});

test("watch finishes pending reads even when releasing the listener fails", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    export const calls = [];
    export const Looper = { getMainLooper: () => ({ close() {}, [Symbol.dispose]() {} }) };
    export const LocationListener = {
      implement: () => ({ ref() { return this; }, close() { throw Error("release"); } }),
    };
    const lm = { isProviderEnabled: () => true, requestLocationUpdates() {}, removeUpdates() {}, close() { calls.push("manager"); } };
    export class LocationManager { constructor(x) { return x; } }
    export const hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
    export const systemService = () => ({ as: () => lm, close() {}, [Symbol.dispose]() {} });
  `);
  const feed = host.watch();
  const read = feed[Symbol.asyncIterator]().next();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(feed.close(), /release/);
  assert.deepEqual(await Promise.race([read, Promise.resolve("still pending")]), { done: true, value: undefined });
  assert.deepEqual(fixture.calls, ["manager"]);
});

test("watch without permission throws on first read (not on call), and { signal } ends and releases", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?signal-and-denied", import.meta.url), `
    export let granted = false;
    export const setGranted = v => { granted = v; };
    export const calls = [];
    export const Looper = { getMainLooper: () => ({ close() {}, [Symbol.dispose]() {} }) };
    export const LocationListener = {
      implement: () => ({ ref() { return this; }, close() { calls.push("listener.close"); } }),
    };
    const lm = {
      isProviderEnabled: () => true,
      requestLocationUpdates() { calls.push("register"); },
      removeUpdates() { calls.push("remove"); },
      close() { calls.push("manager.close"); },
    };
    export class LocationManager { constructor(x) { return x; } }
    export const hasPermission = () => granted, permissionAsked = () => false, requestPermissions = async () => {};
    export const systemService = () => ({ as: () => lm, close() {}, [Symbol.dispose]() {} });
  `);
  // Without permission: watch() returns a Feed without throwing; first read throws PERMISSION_DENIED.
  const denied = host.watch();
  await assert.rejects(denied[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
  assert.deepEqual(fixture.calls, []);

  // With permission: aborting { signal } ends the feed and releases listener + manager.
  fixture.setGranted(true);
  const ac = new AbortController();
  const feed = host.watch({ signal: ac.signal });
  const pending = feed[Symbol.asyncIterator]().next();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.calls, ["register"]);
  ac.abort();
  assert.deepEqual(await pending, { done: true, value: undefined });
  assert.deepEqual(fixture.calls, ["register", "remove", "listener.close", "manager.close"]);
});

test("current() does not leak a 15s timer or touch closed LocationManager when listener fires synchronously", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=wp20-4", import.meta.url), `
    export const calls = [];
    export const Looper = { getMainLooper: () => ({ close() { calls.push("looper.close"); }, [Symbol.dispose]() { this.close(); } }) };
    export const LocationListener = {
      implement: (methods) => ({ _fn: methods.onLocationChanged, ref() { return this; }, close() { calls.push("listener.close"); } }),
    };
    const loc = {
      getLatitude: () => 37.77, getLongitude: () => -122.42,
      hasAccuracy: () => true, getAccuracy: () => 5,
      getTime: () => BigInt(Date.now()),
      close() { calls.push("loc.close"); }, [Symbol.dispose]() { this.close(); },
    };
    let lmClosed = false;
    const lm = {
      isProviderEnabled: () => true,
      requestLocationUpdates(_p, _t, _d, listener) {
        listener._fn(loc);
      },
      getLastKnownLocation() {
        if (lmClosed) calls.push("getLastKnownLocation-after-close");
        return null;
      },
      removeUpdates() { calls.push("removeUpdates"); },
      close() { lmClosed = true; calls.push("lm.close"); },
    };
    export class LocationManager { constructor(x) { return x; } }
    export const hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
    export const systemService = () => ({ as: () => lm, close() {}, [Symbol.dispose]() {} });
  `);
  const activeTimers = new Set();
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  globalThis.setTimeout = (...args) => { const t = origSet(...args); activeTimers.add(t); return t; };
  globalThis.clearTimeout = (t) => { activeTimers.delete(t); return origClear(t); };
  try {
    const pos = await host.current({ timeoutMs: 15000 });
    assert.equal(pos.latitude, 37.77);
    assert.equal(activeTimers.size, 0, `leaked ${activeTimers.size} timer(s) after synchronous fix`);
    assert.ok(!fixture.calls.includes("getLastKnownLocation-after-close"), "must not call getLastKnownLocation after closing lm");
  } finally {
    for (const t of activeTimers) origClear(t);
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
});

test("current() always answers, and takes its listener off, whichever call fails", async () => {
  const run = async (tag, { last = "null", remove = "" }) => {
    const { host, fixture } = await androidHost(new URL(`../src/host/android.ts?${tag}`, import.meta.url), `
      export const calls = [];
      export const Looper = { getMainLooper: () => null };
      export const LocationListener = { implement: () => ({ ref() { return this; }, close() { calls.push("listener"); } }) };
      const fix = () => ({ getLatitude: () => 1, getLongitude: () => 2, hasAccuracy: () => true, getAccuracy: () => 5, getTime: () => BigInt(Date.now()), close() {}, [Symbol.dispose]() {} });
      const lm = {
        isProviderEnabled: () => true,
        requestLocationUpdates(provider) { calls.provider = provider; },
        getLastKnownLocation() { ${last === "throw" ? 'throw new Error("cache")' : `return ${last}`}; },
        removeUpdates() { calls.push("remove"); ${remove} },
        close() { calls.push("manager"); },
      };
      export class LocationManager { constructor(x) { return x; } }
      export const hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
      export const systemService = () => ({ as: () => lm, close() {}, [Symbol.dispose]() {} });
    `);
    const answer = await Promise.race([host.current({ timeoutMs: 20 }).then(p => p.latitude, e => `${e.code} ${e.message}`), new Promise(resolve => setTimeout(resolve, 500, "no answer"))]);
    assert.deepEqual([...fixture.calls], ["remove", "listener", "manager"], tag);
    if (last === "null") assert.equal(fixture.calls.provider, "network", "high accuracy is off unless asked for");
    return answer;
  };
  const broken = `throw new Error("remove");`;
  assert.match(await run("cache-throws", { last: "throw" }), /cache$/);
  assert.equal(await run("fresh-cache", { last: "fix()", remove: broken }), 1);
  assert.match(await run("timeout", { remove: broken }), /^HARDWARE_UNAVAILABLE .*timed out/);
});

test("a fence is ended by the lease that has it, all of them are tried, and one that failed can be tried again", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const alerts = new Map(), refuse = new Set(), log = [];
  let next = 0;
  const receiver = {
    addGeofence(app, id) {
      if (refuse.has(id)) throw Error("refused " + id);
      alerts.set(id, ++next);
      return next;
    },
    removeGeofence(app, id, token) {
      if (alerts.get(id) !== token) return;
      if (refuse.has(id)) throw Error("refused " + id);
      alerts.delete(id);
    },
    addCrossingListener() { log.push("add"); return 42; },
    removeCrossingListener(t) { log.push("remove " + t); },
    pendingCrossings: () => ["d1\thq\tenter\t1000"],
    ackCrossing(_app, id) { log.push("ack " + id); },
  };
  const worker = () => importWithStubs(new URL("../src/host/background/android.ts", import.meta.url), {
    "lith:ffi": "export const jni = { JavaException: class JavaException extends Error {} };",
    "@typelith/bindgen-android/context": "export const application = () => ({}), hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};",
    "@typelith/bindgen-android/errors": "export const javaError = e => e, javaCall = f => f(), javaCallAsync = f => f();",
    "../../gen/android-background.gen.js": `
      export const LapisReceiver = state;
      export const LapisReceiver_CrossingListener = { implement: m => ({ ...m, ref() { return this; }, close() {}, [Symbol.dispose]() {} }) };`,
  }, receiver);
  const host = await worker(), other = await worker();
  const fence = id => ({ id, latitude: 1, longitude: 2, radiusMeters: 3 });
  const old = await host.monitor([fence("home"), fence("work"), fence("shop")]);
  const original = alerts.get("home");
  for (const invalid of [{ latitude: 91 }, { longitude: -181 }]) {
    await assert.rejects(other.monitor([{ ...fence("home"), ...invalid }]), { code: "UNSUPPORTED_OPTION" });
    assert.equal(alerts.get("home"), original);
  }
  const now = await other.monitor([fence("home")]);
  refuse.add("work");
  await assert.rejects(old.close(), /refused work/);
  assert.deepEqual([...alerts.keys()], ["home", "work"]);
  refuse.clear();
  await old.close();
  await old.close();
  assert.deepEqual([...alerts.keys()], ["home"]);
  refuse.add("late");
  await assert.rejects(host.monitor([fence("early"), fence("late")]), /refused late/);
  assert.deepEqual([...alerts.keys()], ["home"]);
  await now.close();
  assert.deepEqual([...alerts.keys()], []);

  // crossings() returns synchronously, delivers finish() for durable ack, and { signal } ends and unregisters.
  const ac = new AbortController();
  const feed = host.crossings({ signal: ac.signal });
  const first = await feed[Symbol.asyncIterator]().next();
  assert.equal(first.done, false);
  assert.equal(first.value.fenceId, "hq");
  await first.value.finish();
  ac.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ["add", "ack d1", "remove 42"]);
});
