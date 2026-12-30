// @lapisui/location on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

import { permissionOf, providerPriority } from "../src/host/android-map.ts";

test("permission mapping and provider priority", () => {
  assert.deepEqual(permissionOf(true, true, false), { state: "granted", scope: "foreground", accuracy: "full" });
  assert.deepEqual(permissionOf(false, true, false), { state: "granted", scope: "foreground", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, false), { state: "prompt", scope: "none", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, true), { state: "denied", scope: "none", accuracy: "reduced" });
  assert.deepEqual(providerPriority(true, true), ["gps", "network", "passive"]);
  assert.deepEqual(providerPriority(false, true), ["network", "gps", "passive"]);
});

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("watch finishes pending reads even when releasing the listener fails", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    export const calls = [], LapisHost = {}, Location = {}, LocationManager = {}, LapisReceiver = {};
    export const Looper = { getMainLooper() {} };
    export const Lith_android_location_LocationListener = { from: () => ({ async close() { throw Error("release"); } }) };
    const lm = { isProviderEnabled: () => true, requestLocationUpdatesStringLongFloatLocationListenerLooper() {},
      removeUpdates() {}, removeUpdatesLocationListener() {}, close() { calls.push("manager"); } };
    export const applicationContext = () => ({ checkSelfPermission: () => 0, getSystemService: () => lm });
  `);
  const feed = await host.watch();
  const read = feed[Symbol.asyncIterator]().next();
  await assert.rejects(feed.close(), /release/);
  assert.deepEqual(await Promise.race([read, Promise.resolve("still pending")]), { done: true, value: undefined });
  assert.deepEqual(fixture.calls, ["manager"]);
});

test("current() does not leak a 15s timer or touch closed LocationManager when listener fires synchronously", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=wp20-4", import.meta.url), `
    export const calls = [];
    export const LapisHost = { permissionAsked: () => false };
    export const LocationManager = {};
    export const Looper = { getMainLooper: () => ({ close() { calls.push("looper.close"); } }) };
    export const Lith_android_location_LocationListener = {
      from: (fn) => ({ _fn: fn, close() { calls.push("listener.close"); } }),
    };
    const loc = {
      getLatitude: () => 37.77, getLongitude: () => -122.42,
      hasAccuracy: () => true, getAccuracy: () => 5,
      getTime: () => BigInt(Date.now()),
      close() { calls.push("loc.close"); },
    };
    let lmClosed = false;
    const lm = {
      isProviderEnabled: () => true,
      requestLocationUpdatesStringLongFloatLocationListenerLooper(_p, _t, _d, listener) {
        listener._fn(loc);
      },
      getLastKnownLocation() {
        if (lmClosed) calls.push("getLastKnownLocation-after-close");
        return undefined;
      },
      removeUpdates() { calls.push("removeUpdates"); },
      close() { lmClosed = true; calls.push("lm.close"); },
    };
    export const applicationContext = () => ({ checkSelfPermission: () => 0, getSystemService: () => lm });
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
  const run = async (tag, { last = "undefined", remove = "" }) => {
    const { host, fixture } = await androidHost(new URL(`../src/host/android.ts?${tag}`, import.meta.url), `
      export const calls = [], LapisHost = {}, LocationManager = {}, Looper = { getMainLooper() {} };
      export const Lith_android_location_LocationListener = { from: () => ({ async close() { calls.push("listener"); } }) };
      const fix = () => ({ getLatitude: () => 1, getLongitude: () => 2, hasAccuracy: () => true, getAccuracy: () => 5, getTime: () => BigInt(Date.now()), close() {} });
      const lm = { isProviderEnabled: () => true, requestLocationUpdatesStringLongFloatLocationListenerLooper(provider) { calls.provider = provider; }, getLastKnownLocation() { ${last === "throw" ? 'throw new Error("cache")' : `return ${last}`}; },
        removeUpdates() { calls.push("remove"); ${remove} }, close() { calls.push("manager"); } };
      export const applicationContext = () => ({ checkSelfPermission: () => 0, getSystemService: () => lm });
    `);
    const answer = await Promise.race([host.current({ timeoutMs: 20 }).then(p => p.latitude, e => `${e.code} ${e.message}`), new Promise(resolve => setTimeout(resolve, 500, "no answer"))]);
    assert.deepEqual([...fixture.calls], ["remove", "listener", "manager"], tag);
    if (last === "undefined") assert.equal(fixture.calls.provider, "network", "high accuracy is off unless asked for");
    return answer;
  };
  const broken = `throw new Error("remove");`;
  assert.match(await run("cache-throws", { last: "throw" }), /cache$/);
  assert.equal(await run("fresh-cache", { last: "fix()", remove: broken }), 1);
  assert.match(await run("timeout", { remove: broken }), /^HARDWARE_UNAVAILABLE .*timed out/);
});

test("a fence is ended by the lease that has it, all of them are tried, and one that failed can be tried again", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const alerts = new Map(), refuse = new Set();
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
  };
  const worker = () => importWithStubs(new URL("../src/host/background/android.ts", import.meta.url), {
    "./android-bridge.js": "export const backgroundApplicationContext = () => ({ checkSelfPermission: () => 0 });",
    "../../gen/android-background.gen.js": "export const LapisHost = {}, LapisReceiver = state;",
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
});
