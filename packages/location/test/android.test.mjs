// @lapisui/location on Android: unit tests + drift check + dev/release E2E on the real Android emulator
// driving runtime location permission dialog + `adb -s emulator-5554 emu geo fix`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { permissionOf, providerPriority } from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2elocation";
const skip = skipReason();
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-background.sh", stem: "android-background" });

test("permission mapping and provider priority", () => {
  assert.deepEqual(permissionOf(true, true, false), { state: "granted", scope: "foreground", accuracy: "full" });
  assert.deepEqual(permissionOf(false, true, false), { state: "granted", scope: "foreground", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, false), { state: "prompt", scope: "none", accuracy: "reduced" });
  assert.deepEqual(permissionOf(false, false, true), { state: "denied", scope: "none", accuracy: "reduced" });
  assert.deepEqual(providerPriority(true, true), ["gps", "network", "passive"]);
  assert.deepEqual(providerPriority(false, true), ["network", "gps", "passive"]);
});

const FENCE_INTERVAL = "location_background_throttle_proximity_alert_interval_ms";
const FENCES_SEEN = "/data/local/tmp/lith-fences-seen";

for (const mode of ["dev", "release"]) {
  test(`a lith APK requests location permission and reads real GPS fixes through @lapisui/location (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/location-main.ts"), appId: APP, name: "E2ELocation", mode });
    try {
      installAndStart(built.apk, APP, {
        before: () => {
          adb("shell", "pm", "revoke", APP, "android.permission.ACCESS_FINE_LOCATION");
          adb("shell", "pm", "revoke", APP, "android.permission.ACCESS_COARSE_LOCATION");
          adb("shell", "settings", "put", "secure", "location_mode", "3");
        },
      });
      const before = JSON.parse(waitLog(afterPrefix("before "), "before"));
      assert.deepEqual(before.permission, { state: "prompt", scope: "none", accuracy: "reduced" });
      assert.equal(before.currentDenied, "PERMISSION_DENIED");

      // 1. Drive real Android PermissionController location dialog ("While using the app")
      waitLog(ls => ls.includes("requesting_perm") || undefined, "requesting_perm");
      const allowBtn = findUiCenter(/<node[^>]*resource-id="com\.android\.permissioncontroller:id\/permission_allow_foreground_only_button"[^>]*>/);
      assert.ok(allowBtn, "Android location permission dialog Allow button appeared");
      adb("shell", "input", "tap", String(allowBtn.x), String(allowBtn.y));
      const granted = JSON.parse(waitLog(afterPrefix("granted "), "granted"));
      assert.deepEqual(granted.req, { state: "granted", scope: "foreground", accuracy: "full" });
      assert.deepEqual(granted.perm, { state: "granted", scope: "foreground", accuracy: "full" });

      // 2. Drive current() with real emulator GPS fix (San Francisco: lon -122.4194, lat 37.7749)
      waitLog(ls => ls.includes("awaiting_current") || undefined, "awaiting_current");
      const fix1 = adb("emu", "geo", "fix", "-122.4194", "37.7749");
      assert.equal(fix1.status, 0, fix1.stderr);
      const p1 = JSON.parse(waitLog(afterPrefix("current "), "current"));
      assert.ok(Math.abs(p1.latitude - 37.7749) < 0.01, `expected lat ~37.7749, got ${p1.latitude}`);
      assert.ok(Math.abs(p1.longitude - (-122.4194)) < 0.01, `expected lon ~-122.4194, got ${p1.longitude}`);

      // 3. Drive watch() with a second GPS fix (Tokyo: lon 139.6917, lat 35.6895)
      waitLog(ls => ls.includes("watching") || undefined, "watching");
      const fix2 = adb("emu", "geo", "fix", "139.6917", "35.6895");
      assert.equal(fix2.status, 0, fix2.stderr);
      const p2 = waitLog(
        ls => ls.filter(l => l.startsWith("watch ")).map(l => JSON.parse(l.slice(6))).find(p => Math.abs(p.latitude - 35.6895) < 0.05),
        "watch fix near Tokyo",
      );
      assert.ok(Math.abs(p2.longitude - 139.6917) < 0.05, `expected lon ~139.6917, got ${p2.longitude}`);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });

  test(`a lith APK runs @lapisui/location/background permission gating and geofence crossings (${mode})`, { skip }, async () => {
    const appId = `${APP}.bg`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/background-main.ts"), appId, name: "E2ELocationBg", mode });
    try {
      // Fresh install (no pm revoke, which would mark USER_FIXED and suppress the background permission screen)
      adb("uninstall", appId);
      installAndStart(built.apk, appId, {
        before: () => {
          adb("shell", "settings", "put", "secure", "location_mode", "3");
          shell("rm", "-f", FENCES_SEEN);
          // Android looks at the regions of an application every 30 minutes; every second here
          shell("settings", "put", "global", FENCE_INTERVAL, "1000");
          assert.equal(adb("emu", "geo", "fix", "-122.0", "37.0").status, 0); // outside the region
        },
      });
      assert.equal(JSON.parse(waitLog(afterPrefix("before_fg "), "before_fg")), "PERMISSION_DENIED");

      // Step 1: tap "While using the app" on Android's foreground location dialog
      waitLog(ls => ls.includes("requesting_fg") || undefined, "requesting_fg");
      const fgBtn = findUiCenter(/<node[^>]*resource-id="com\.android\.permissioncontroller:id\/permission_allow_foreground_only_button"[^>]*>/);
      assert.ok(fgBtn, "Android foreground location dialog Allow button appeared");
      adb("shell", "input", "tap", String(fgBtn.x), String(fgBtn.y));
      const fgPerm = JSON.parse(waitLog(afterPrefix("fg_granted "), "fg_granted"));
      assert.deepEqual(fgPerm, { state: "granted", scope: "foreground", accuracy: "full" });

      const beforeBg = JSON.parse(waitLog(afterPrefix("before_bg "), "before_bg"));
      assert.deepEqual(beforeBg, { watch: "NOT_IMPLEMENTED", monitorDenied: "PERMISSION_DENIED" });

      // Step 2: drive the real Android PermissionController "Allow all the time" screen for ACCESS_BACKGROUND_LOCATION
      waitLog(ls => ls.includes("requesting_bg") || undefined, "requesting_bg");
      const allowAll = findUiCenter(/<node[^>]*resource-id="com\.android\.permissioncontroller:id\/allow_always_radio_button"[^>]*>|<node[^>]*class="android\.widget\.RadioButton"[^>]*text="Allow all the time"[^>]*>/i, 20);
      assert.ok(allowAll, "Android background location RadioButton 'Allow all the time' appeared");
      adb("shell", "input", "tap", String(allowAll.x), String(allowAll.y));
      shell("sleep", "1");
      // Android 11+ opens App Location Permissions settings; navigate back to complete onRequestPermissionsResult
      shell("input", "keyevent", "KEYCODE_BACK");
      const bgPerm = JSON.parse(waitLog(afterPrefix("bg_granted "), "bg_granted"));
      assert.deepEqual(bgPerm, { state: "granted", scope: "background", accuracy: "full" });

      waitLog(ls => ls.includes("monitoring") || undefined, "monitoring");
      const fences = () => shell("dumpsys", "location").split("\n").filter(l => l.includes(appId) && l.includes("Geofence["));
      const circles = fences();
      assert.ok(circles.some(l => l.includes("37.77")), "the fence is registered: " + circles.join("\n"));
      assert.ok(!circles.some(l => l.includes("35.68")), "the circle that it replaced is gone: " + circles.join("\n"));
      assert.equal(adb("shell", "touch", FENCES_SEEN).status, 0);

      assert.equal(JSON.parse(waitLog(afterPrefix("watch "), "watch")), "NOT_IMPLEMENTED");
      // The system reports the crossing while the application is in the background
      shell("input", "keyevent", "KEYCODE_HOME");
      assert.equal(adb("emu", "geo", "fix", "-122.4194", "37.7749").status, 0);
      const crossing = JSON.parse(waitLog(afterPrefix("crossing "), "crossing"));
      assert.deepEqual(crossing, { fenceId: "hq", transition: "enter", hasId: true });
      waitLog(ls => ls.includes("done") || undefined, "done");
      assert.deepEqual(fences(), [], "the end of the lease ends the fence");
    } finally {
      shell("settings", "delete", "global", FENCE_INTERVAL);
      shell("rm", "-f", FENCES_SEEN);
      stopApp(appId);
      built.cleanup();
    }
  });
}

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
