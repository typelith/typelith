import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import * as network from "@lapisui/device/network";
import * as power from "@lapisui/device/power";
import { watch as watchNetwork, status as networkStatus } from "../src/host/network/web.ts";
import { watch as watchPower, status as powerStatus, keepAwake } from "../src/host/power/web.ts";

test("default host gives feeds at once and rejects at the first read", async () => {
  for (const fn of [network.watch, network.watchDefault, power.watch]) {
    const feed = fn();
    await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
    const aborted = fn({ signal: AbortSignal.abort() });
    assert.equal((await aborted[Symbol.asyncIterator]().next()).done, true);
  }
  for (const fn of [network.status, power.status, power.keepAwake]) {
    await assert.rejects(fn(), { code: "UNSUPPORTED_OS" });
  }
});

test("network keeps only the latest event and never assumes validation", async t => {
  const events = new EventTarget();
  const connection = Object.assign(new EventTarget(), { saveData: true });
  globalThis.addEventListener = events.addEventListener.bind(events);
  Object.assign(navigator, { connection, onLine: true });
  t.after(() => { delete globalThis.addEventListener; delete navigator.connection; delete navigator.onLine; });
  assert.deepEqual(await networkStatus(), { internet: "unknown", metered: null });
  const feed = watchNetwork();
  const it = feed[Symbol.asyncIterator]();
  navigator.onLine = false;
  events.dispatchEvent(new Event("offline"));
  connection.metered = false;
  connection.dispatchEvent(new Event("change"));
  assert.deepEqual((await it.next()).value, { internet: "none", metered: false });
  const waiting = it.next();
  await feed.close();
  assert.equal((await waiting).done, true);
  assert.equal(getEventListeners(connection, "change").length, 0);
  assert.equal(getEventListeners(events, "online").length, 0);

  const caller = new AbortController();
  const bySignal = watchNetwork({ signal: caller.signal })[Symbol.asyncIterator]();
  assert.deepEqual((await bySignal.next()).value, { internet: "none", metered: false });
  const pending = bySignal.next();
  caller.abort();
  assert.equal((await pending).done, true);
  assert.equal(getEventListeners(connection, "change").length, 0);
  assert.equal(getEventListeners(events, "online").length, 0);
});

test("battery snapshot, updates and iterator return detach", async t => {
  const battery = Object.assign(new EventTarget(), { level: 0.5, charging: true });
  navigator.getBattery = async () => battery;
  t.after(() => { delete navigator.getBattery; });
  assert.deepEqual(await powerStatus(), { batteryLevel: 0.5, charging: true, thermal: "unknown" });
  const it = watchPower()[Symbol.asyncIterator]();
  assert.equal((await it.next()).value.charging, true);
  battery.level = 0.7;
  battery.dispatchEvent(new Event("levelchange"));
  assert.equal((await it.next()).value.batteryLevel, 0.7);
  await it.return();
  assert.equal(getEventListeners(battery, "chargingchange").length, 0);
  assert.equal(getEventListeners(battery, "levelchange").length, 0);

  const caller = new AbortController();
  const bySignal = watchPower({ signal: caller.signal })[Symbol.asyncIterator]();
  assert.equal((await bySignal.next()).value.batteryLevel, 0.7);
  const pending = bySignal.next();
  caller.abort();
  assert.equal((await pending).done, true);
  assert.equal(getEventListeners(battery, "chargingchange").length, 0);
  assert.equal(getEventListeners(battery, "levelchange").length, 0);
});

test("wake lock distinguishes explicit release, revocation and loss", async t => {
  t.after(() => { delete navigator.wakeLock; });
  for (const reason of ["closed", "revoked", "lost"]) {
    const sentinel = new EventTarget();
    let calls = 0;
    sentinel.release = async () => {
      calls++;
      if (reason === "lost") throw new Error("gone");
      sentinel.released = true;
      sentinel.dispatchEvent(new Event("release"));
    };
    navigator.wakeLock = { request: async kind => { assert.equal(kind, "screen"); return sentinel; } };
    const lease = await keepAwake();
    if (reason === "revoked") await sentinel.release();
    if (reason === "lost") await assert.rejects(lease.close(), { code: "INTERNAL" });
    else await Promise.all([lease.close(), lease[Symbol.asyncDispose]()]);
    assert.equal(await lease.released, reason);
    assert.equal(calls, 1);
  }
});

test("closing during battery setup does not leave listeners behind", async t => {
  const battery = new EventTarget();
  const pending = Promise.withResolvers();
  navigator.getBattery = () => pending.promise;
  t.after(() => { delete navigator.getBattery; });
  const feed = watchPower();
  const done = feed[Symbol.asyncDispose]();
  pending.resolve(battery);
  await done;
  assert.equal(getEventListeners(battery, "chargingchange").length, 0);
  assert.equal((await feed[Symbol.asyncIterator]().next()).done, true);
});
