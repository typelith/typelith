import assert from "node:assert/strict";
import test from "node:test";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { PlatformError } from "@lapisui/capability-types";
import { snapshotOf, assertionError } from "../src/host/power/macos-map.ts";
import { statusOf, networkOf } from "../src/host/network/macos-map.ts";

const binding = "export const installTransport = () => {};";
const transport = { "@typelith/bindgen-darwin": "export const swiftTransport = () => ({});" };
const refused = code => error => error instanceof PlatformError && error.code === code;

test("the battery is a fraction and a full or paused battery on mains still counts as charging", () => {
  const ac = { current: 40, maximum: 50, state: "AC Power" };
  assert.deepEqual(snapshotOf(null, "fair"), { batteryLevel: null, charging: null, thermal: "fair" });
  assert.deepEqual(snapshotOf(ac, "nominal"), { batteryLevel: 0.8, charging: true, thermal: "nominal" });
  assert.deepEqual(snapshotOf({ ...ac, current: 50 }, "serious"), { batteryLevel: 1, charging: true, thermal: "serious" });
  assert.deepEqual(snapshotOf({ ...ac, current: 0, state: "Battery Power" }, "critical"), { batteryLevel: 0, charging: false, thermal: "critical" });
  assert.deepEqual(snapshotOf({ ...ac, maximum: 0, state: "Off Line" }, "future"), { batteryLevel: null, charging: null, thermal: "unknown" });
  for (const missing of [{ current: -1 }, { current: null }, { maximum: null }]) {
    assert.equal(snapshotOf({ ...ac, ...missing }, "nominal").batteryLevel, null);
  }
  assert.equal(snapshotOf({ ...ac, current: 60 }, "nominal").batteryLevel, 1);
});

async function power(state) {
  return importWithStubs(new URL("../src/host/power/macos.ts", import.meta.url), {
    ...transport,
    "../../gen/macos-Foundation.gen.js": binding + `
      export const ProcessInfo = { processInfo: () => ({
        thermalState: () => ({ kind: state.thermal }), processName: () => "probe", async close() { state.infoClosed++; },
        [Symbol.asyncDispose]() { return this.close(); }
      }) };`,
    "../../gen/macos-DevicePower.gen.js": binding + `
      export const PowerUpdates = { init(refresh) {
        state.refresh = refresh;
        return { watchesSources: () => state.notifications, async close() { state.closed++; } };
      } };`,
    "@typelith/bindgen-darwin/cf": `
      export const owned = value => ({ value, [Symbol.dispose]() { state.disposed++; } }), cfString = owned;
      export const count = list => list.length, item = (list, i) => list[i];
      export const text = (d, k) => d[k] ?? null, integer = text, flag = text;`,
    "lith:ffi": `
      export const dlopen = () => ({ functions: {
        IOPSCopyPowerSourcesInfo() { state.reads++; return state.sources; },
        IOPSCopyPowerSourcesList: info => info,
        IOPSGetPowerSourceDescription: (_, source) => source,
        IOPMAssertionCreateWithName(type, level, name, out) {
          state.request = [type, level, name]; out[0] = 42; return state.create;
        },
        IOPMAssertionRelease(id) { state.ids.push(id); return state.release; }
      } });`,
  }, state);
}

const battery = { Type: "InternalBattery", "Is Present": true, "Power Source State": "AC Power", "Max Capacity": 100, "Current Capacity": 80 };
function initial() {
  return { sources: [{ Type: "UPS" }, { ...battery, "Is Present": false }], thermal: "fair", notifications: true,
    reads: 0, disposed: 0, closed: 0, infoClosed: 0, ids: [], create: 0, release: 0 };
}

test("power updates ignore absent batteries, UPSs and repeated readings, and release on failure", async () => {
  const state = initial(), host = await power(state);
  const feed = host.watchPower(), iterator = feed[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, snapshotOf(null, "fair"));
  const change = iterator.next();
  state.refresh();
  state.sources.push(battery);
  state.refresh();
  assert.deepEqual((await change).value, { batteryLevel: 0.8, charging: true, thermal: "fair" });
  state.thermal = "serious";
  state.refresh();
  assert.equal((await iterator.next()).value.thermal, "serious");
  const failed = iterator.next();
  state.sources = [0n];
  state.refresh();
  await assert.rejects(failed, refused("INTERNAL"));
  await feed.close();
  await feed.close();
  state.refresh();
  assert.deepEqual([state.reads, state.disposed, state.closed, state.infoClosed], [5, 10, 1, 1]);
});

test("only a refused power source subscription needs the 30 second fallback", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const notifications of [true, false]) {
    const state = { ...initial(), notifications }, host = await power(state);
    const feed = host.watchPower();
    t.mock.timers.tick(29999);
    assert.equal(state.reads, 1);
    t.mock.timers.tick(1);
    assert.equal(state.reads, notifications ? 1 : 2);
    await feed.close();
    t.mock.timers.tick(30000);
    assert.equal(state.reads, notifications ? 1 : 2);
    assert.equal(state.closed, 1);
  }
});

test("display assertion errors retain the reason and a failed release is reported once", async () => {
  const state = initial(), host = await power(state);
  for (const [result, code] of [[0xe00002c1, "PERMISSION_DENIED"], [0xe00002e2, "SYSTEM_POLICY"],
    [0xe00002c7, "UNSUPPORTED_OS"], [0xe00002e3, "HARDWARE_UNAVAILABLE"], [0xe00002bc, "INTERNAL"]]) {
    state.create = result | 0;
    assert.equal(assertionError(state.create), code);
    await assert.rejects(host.keepAwake(), refused(code));
  }
  state.create = 0;
  const lock = await host.keepAwake();
  assert.deepEqual(state.request, ["PreventUserIdleDisplaySleep", 255, "probe"]);
  state.release = 1;
  await assert.rejects(lock.close(), refused("INTERNAL"));
  await assert.rejects(lock.close(), refused("INTERNAL"));
  assert.equal(await lock.released, "lost");
  assert.deepEqual(state.ids, [42]);
  assert.equal(state.disposed, 12);
});

const path = { status: "satisfied", isExpensive: false, isConstrained: false, firstInterface: "en0", gateways: ["192.0.2.1:0", "[2001:db8::1]:0"] };
test("a usable route has unknown internet access and either cost flag makes it metered", () => {
  assert.deepEqual(statusOf(path), { internet: "unknown", metered: false });
  assert.deepEqual(statusOf({ ...path, status: "requiresConnection", isConstrained: true }), { internet: "limited", metered: true });
  assert.deepEqual(statusOf({ ...path, status: "unsatisfied", isExpensive: true }), { internet: "none", metered: true });
  assert.deepEqual(statusOf({ ...path, status: "future", isExpensive: true, isConstrained: true }), { internet: "unknown", metered: true });
  assert.equal(networkOf({ ...path, firstInterface: undefined }), null);
  assert.equal(networkOf({ ...path, status: "unsatisfied" }), null);
  assert.equal(networkOf({ ...path, gateways: [] }), "en0");
  assert.notEqual(networkOf({ ...path, firstInterface: "en1" }), networkOf(path));
});

async function network(state) {
  return importWithStubs(new URL("../src/host/network/macos.ts", import.meta.url), {
    ...transport,
    "../../gen/macos-DeviceNetwork.gen.js": binding + `
      export const PathUpdates = { init(receive) {
        state.receive = receive;
        return { async close() { state.closed++; } };
      } };`,
  }, state);
}

test("a gateway change distinguishes two networks with the same status, a reorder does not", async () => {
  const state = { closed: 0 }, host = await network(state);
  for (const watch of [host.watchDefaultNetwork, host.watchNetwork]) {
    const feed = watch(), it = feed[Symbol.asyncIterator]();
    state.receive(path);
    const names = watch === host.watchDefaultNetwork;
    assert.deepEqual((await it.next()).value, names ? networkOf(path) : statusOf(path));
    const next = it.next();
    state.receive({ ...path, gateways: [...path.gateways].reverse() });
    const moved = { ...path, gateways: ["192.0.2.2:0"] };
    state.receive(moved);
    state.receive({ ...moved, status: "unsatisfied" });
    assert.deepEqual((await next).value, names ? "en0 192.0.2.2:0" : { internet: "none", metered: false });
    if (names) assert.equal((await it.next()).value, null);
    await feed.close();
    await feed.close();
    assert.equal((await it.next()).done, true);
  }
  assert.equal(state.closed, 2);
});

test("the first real path supplies a snapshot and a missing callback times out and closes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const state = { closed: 0 }, host = await network(state);
  const snapshot = host.networkStatus();
  state.receive(path);
  assert.deepEqual(await snapshot, statusOf(path));
  assert.equal(state.closed, 1);
  const missing = host.networkStatus();
  t.mock.timers.tick(30000);
  await assert.rejects(missing, refused("TIMED_OUT"));
  assert.equal(state.closed, 2);
});
