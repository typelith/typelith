// @lapisui/device on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import pkg from "../package.json" with { type: "json" };

import { chargingOf, levelOf, snapshotOf, thermalOf } from "../src/host/power/android-map.ts";
import { NET_CAPABILITY, statusOf } from "../src/host/network/android-map.ts";


test("battery extras map onto the power contract", () => {
  assert.equal(levelOf(42, 100), 0.42);
  assert.equal(levelOf(-1, 100), null, "no level extra");
  assert.equal(levelOf(5, 0), null, "scale 0 is not a battery");
  assert.equal(levelOf(120, 100), 1);
  assert.equal(chargingOf(true, 2, 1), true, "CHARGING");
  assert.equal(chargingOf(true, 5, 1), true, "FULL on a charger");
  assert.equal(chargingOf(true, 3, 0), false, "DISCHARGING");
  assert.equal(chargingOf(true, 4, 1), false, "NOT_CHARGING while plugged: the charger is not feeding it");
  assert.equal(chargingOf(true, 1, 0), null, "UNKNOWN status, unplugged");
  assert.equal(chargingOf(true, 1, 2), true, "UNKNOWN status, plugged");
  assert.equal(chargingOf(false, 2, 1), null, "no battery present");
  assert.deepEqual(snapshotOf({ level: 7, scale: 10, status: 2, plugged: 1, present: true }), { batteryLevel: 0.7, charging: true, thermal: "unknown" });
  assert.deepEqual(snapshotOf({ level: 7, scale: 10, status: 2, plugged: 1, present: true, thermal: 3 }), { batteryLevel: 0.7, charging: true, thermal: "serious" });
  assert.deepEqual([-1, 0, 1, 2, 3, 4, 5, 6, 7].map(thermalOf), ["unknown", "nominal", "fair", "fair", "serious", "critical", "critical", "critical", "unknown"]);
  assert.deepEqual(snapshotOf({ level: 7, scale: 10, status: 2, plugged: 1, present: false }), { batteryLevel: null, charging: null, thermal: "unknown" });
});

test("network capabilities map onto the network contract", () => {
  assert.deepEqual(statusOf(null), { internet: "none", metered: null });
  assert.deepEqual(statusOf({ internet: true, validated: true, captive: false, notMetered: true }), { internet: "validated", metered: false });
  assert.deepEqual(statusOf({ internet: true, validated: true, captive: false, notMetered: false }), { internet: "validated", metered: true });
  assert.deepEqual(statusOf({ internet: true, validated: false, captive: true, notMetered: true }), { internet: "captive", metered: false });
  assert.deepEqual(statusOf({ internet: true, validated: false, captive: false, notMetered: false }), { internet: "limited", metered: true }, "up, not validated");
  assert.deepEqual(statusOf({ internet: false, validated: false, captive: false, notMetered: true }), { internet: "limited", metered: false }, "no INTERNET capability");
  assert.deepEqual(NET_CAPABILITY, { INTERNET: 12, NOT_METERED: 11, VALIDATED: 16, CAPTIVE_PORTAL: 17 });
});

test("only /network declares the permission to look at the network", () => {
  assert.deepEqual(pkg.lith.android, { "./network": { permissions: ["android.permission.ACCESS_NETWORK_STATE"] } });
});

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("keepAwake() removes its AbortSignal listener when closed normally", async () => {
  const { host, fixture: { holders } } = await androidHost(new URL("../src/host/power/android.ts", import.meta.url), `
    export class Context {}
    export const Intent = { ACTION_BATTERY_CHANGED: "ACTION_BATTERY_CHANGED" };
    export const IntentFilter = {};
    export const holders = [];
    export const LapisWindow = { keepScreenOn(holder, on) { on ? holders.push(holder) : holders.splice(holders.indexOf(holder), 1); return true; } };
    export const PowerManager = {};
    export const application = () => ({});
    export const systemService = () => null;
  `);
  const ac = new AbortController();
  let added = 0;
  let removed = 0;
  const origAdd = ac.signal.addEventListener.bind(ac.signal);
  const origRemove = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = (...args) => { if (args[0] === "abort") added++; return origAdd(...args); };
  ac.signal.removeEventListener = (...args) => { if (args[0] === "abort") removed++; return origRemove(...args); };

  const wake = await host.keepAwake({ signal: ac.signal });
  assert.equal(added, 1);
  assert.equal(holders.length, 1);
  await wake.close();
  await wake.close();
  assert.equal(await wake.released, "closed");
  assert.equal(holders.length, 0, "given back");
  const w1 = await host.keepAwake();
  const w2 = await host.keepAwake();
  const [first, second] = holders;
  await w1.close();
  await w1.close();
  assert.deepEqual([holders.length, holders[0] === second, first.closed, second.closed], [1, true, true, false], "screen stays on while second lease is still active");
  await w2.close();
  assert.equal(holders.length, 0, "screen released only after last active lease closes");
  assert.equal(removed, 1, `leaked AbortSignal listener on close(): added=${added}, removed=${removed}`);
});
