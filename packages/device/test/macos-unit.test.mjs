import assert from "node:assert/strict";
import test from "node:test";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { PlatformError } from "@lapisui/capability-types";
import { snapshotOf, assertionError } from "../src/host/power/macos-map.ts";
import { statusOf, networkOf } from "../src/host/network/macos-map.ts";

const refused = code => error => error instanceof PlatformError && error.code === code;

test("the battery is a fraction and a full or paused battery on mains still counts as charging", () => {
  const ac = { current: 40, maximum: 50, state: "AC Power" };
  assert.deepEqual(snapshotOf(null, 1n), { batteryLevel: null, charging: null, thermal: "fair" });
  assert.deepEqual(snapshotOf(ac, 0n), { batteryLevel: 0.8, charging: true, thermal: "nominal" });
  assert.deepEqual(snapshotOf({ ...ac, current: 50 }, 2n), { batteryLevel: 1, charging: true, thermal: "serious" });
  assert.deepEqual(snapshotOf({ ...ac, current: 0, state: "Battery Power" }, 3n), { batteryLevel: 0, charging: false, thermal: "critical" });
  assert.deepEqual(snapshotOf({ ...ac, maximum: 0, state: "Off Line" }, 99n), { batteryLevel: null, charging: null, thermal: "unknown" });
  for (const missing of [{ current: -1 }, { current: null }, { maximum: null }]) {
    assert.equal(snapshotOf({ ...ac, ...missing }, 0n).batteryLevel, null);
  }
  assert.equal(snapshotOf({ ...ac, current: 60 }, 0n).batteryLevel, 1);
});

async function power(state) {
  return importWithStubs(new URL("../src/host/power/macos.ts", import.meta.url), {
    "@lapisui/capability-types/objc": `
      export function observeNotifications(_names, listener) {
        state.refresh = listener;
        return { close() { state.closed++; }, [Symbol.dispose]() { this.close(); } };
      }`,
    "../../gen/macos.gen.js": `
      export const NSProcessInfo = { get processInfo() { return {
        get thermalState() { return state.thermal; },
        get processName() { return "probe"; },
        close() { state.infoClosed++; },
        [Symbol.dispose]() { this.close(); },
      }; } };
      export const dispatch_queue_create = () => ({ close() { state.queuesClosed++; }, [Symbol.dispose]() { this.close(); } });
      export const notify_register_dispatch = (_name, out, _queue, handler) => {
        if (!state.notifications) return 1;
        new DataView(out.buffer, out.byteOffset, out.byteLength).setInt32(0, 7, true);
        state.notify = handler;
        return 0;
      };
      export const notify_cancel = token => { state.cancelled.push(token); return 0; };`,
    "@lapisui/capability-types/cf": `
      export const owned = value => ({ value, [Symbol.dispose]() { state.disposed++; } }), cfString = owned;
      export const count = list => list.length, item = (list, i) => list[i];
      export const text = (d, k) => d[k] ?? null, integer = text, flag = text;`,
    "lith:ffi": `
      export const objc = { constant: name => name };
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
  return { sources: [{ Type: "UPS" }, { ...battery, "Is Present": false }], thermal: 1n, notifications: true,
    reads: 0, disposed: 0, closed: 0, infoClosed: 0, queuesClosed: 0, cancelled: [], ids: [], create: 0, release: 0 };
}

test("power updates ignore absent batteries, UPSs and repeated readings, and release on failure", async () => {
  const state = initial(), host = await power(state);
  const feed = host.watch(), iterator = feed[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, snapshotOf(null, 1n));
  const change = iterator.next();
  state.refresh();
  state.sources.push(battery);
  state.notify(7);
  assert.deepEqual((await change).value, { batteryLevel: 0.8, charging: true, thermal: "fair" });
  state.thermal = 2n;
  state.refresh();
  assert.equal((await iterator.next()).value.thermal, "serious");
  const failed = iterator.next();
  state.sources = [0n];
  state.refresh();
  await assert.rejects(failed, refused("INTERNAL"));
  await feed.close();
  await feed.close();
  state.refresh();
  assert.deepEqual([state.reads, state.disposed, state.closed, state.infoClosed, state.queuesClosed, state.cancelled],
    [5, 10, 1, 1, 1, [7]]);
});

test("only a refused power source subscription needs the 30 second fallback", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const notifications of [true, false]) {
    const state = { ...initial(), notifications }, host = await power(state);
    const feed = host.watch();
    t.mock.timers.tick(29999);
    assert.equal(state.reads, 1);
    t.mock.timers.tick(1);
    assert.equal(state.reads, notifications ? 1 : 2);
    await feed.close();
    t.mock.timers.tick(30000);
    assert.equal(state.reads, notifications ? 1 : 2);
    assert.equal(state.closed, 1);
    assert.equal(state.queuesClosed, 1);
    assert.deepEqual(state.cancelled, notifications ? [7] : []);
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

const path = { status: 1, isExpensive: false, isConstrained: false, firstInterface: "en0", gateways: ["192.0.2.1:0", "[2001:db8::1]:0"] };
test("a usable route has unknown internet access and either cost flag makes it metered", () => {
  assert.deepEqual(statusOf(path), { internet: "unknown", metered: false });
  assert.deepEqual(statusOf({ ...path, status: 3, isConstrained: true }), { internet: "limited", metered: true });
  assert.deepEqual(statusOf({ ...path, status: 2, isExpensive: true }), { internet: "none", metered: true });
  assert.deepEqual(statusOf({ ...path, status: 99, isExpensive: true, isConstrained: true }), { internet: "unknown", metered: true });
  assert.equal(networkOf({ ...path, firstInterface: undefined }), null);
  assert.equal(networkOf({ ...path, status: 2 }), null);
  assert.equal(networkOf({ ...path, gateways: [] }), "en0");
  assert.notEqual(networkOf({ ...path, firstInterface: "en1" }), networkOf(path));
});

async function network(state) {
  return importWithStubs(new URL("../src/host/network/macos.ts", import.meta.url), {
    "lith:ffi": `
      export const toString = ptr => ptr === 0n ? null : state.strings.get(ptr) ?? null;
      export const toBuffer = () => new Uint8Array(16);`,
    "../../gen/macos.gen.js": `
      const disposable = o => Object.assign({ close() {}, [Symbol.dispose]() {} }, o);
      state.strings = new Map();
      let nextStr = 1n;
      const intern = s => { const id = nextStr++; state.strings.set(id, s); return id; };
      export const nw_endpoint_type_address = 1, nw_endpoint_type_host = 2;
      export const dispatch_queue_create = () => disposable({});
      export const nw_path_monitor_create = () => disposable({});
      export const nw_path_monitor_set_queue = () => {};
      export const nw_path_monitor_set_update_handler = (_m, fn) => {
        state.receive = p => fn(disposable(p));
      };
      export const nw_path_monitor_set_cancel_handler = (_m, fn) => { state.onCancel = fn; };
      export const nw_path_monitor_start = () => {};
      export const nw_path_monitor_cancel = () => { state.closed++; state.onCancel?.(); };
      export const nw_path_get_status = p => p.status;
      export const nw_path_is_expensive = p => p.isExpensive;
      export const nw_path_is_constrained = p => p.isConstrained;
      export const nw_path_enumerate_interfaces = (p, fn) => { if (p.firstInterface !== undefined) fn(disposable({ name: p.firstInterface })); };
      export const nw_interface_get_name = i => intern(i.name);
      export const nw_path_enumerate_gateways = (p, fn) => { for (const g of p.gateways) { const i = g.lastIndexOf(":"); fn(disposable({ host: g.slice(0, i), port: Number(g.slice(i + 1)) })); } };
      export const nw_endpoint_get_type = () => 2;
      export const nw_endpoint_get_address = () => 0n;
      export const nw_endpoint_get_hostname = ep => intern(ep.host);
      export const nw_endpoint_get_port = ep => ep.port;`,
  }, state);
}

test("a gateway change distinguishes two networks with the same status, a reorder does not", async () => {
  const state = { closed: 0 }, host = await network(state);
  for (const watch of [host.watchDefault, host.watch]) {
    const feed = watch(), it = feed[Symbol.asyncIterator]();
    state.receive(path);
    const names = watch === host.watchDefault;
    assert.deepEqual((await it.next()).value, names ? networkOf(path) : statusOf(path));
    const next = it.next();
    state.receive({ ...path, gateways: [...path.gateways].reverse() });
    const moved = { ...path, gateways: ["192.0.2.2:0"] };
    state.receive(moved);
    state.receive({ ...moved, status: 2 });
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
  const snapshot = host.status();
  state.receive(path);
  assert.deepEqual(await snapshot, statusOf(path));
  assert.equal(state.closed, 1);
  const missing = host.status();
  t.mock.timers.tick(30000);
  await assert.rejects(missing, refused("TIMED_OUT"));
  assert.equal(state.closed, 2);
});

test("an aborted signal ends macOS power and network feeds and releases resources", async () => {
  const pState = initial(), pHost = await power(pState);
  const pPre = pHost.watch({ signal: AbortSignal.abort() });
  assert.equal((await pPre[Symbol.asyncIterator]().next()).done, true);
  assert.equal(pState.reads, 0, "pre-aborted power feed starts nothing");
  const pCaller = new AbortController();
  const pFeed = pHost.watch({ signal: pCaller.signal }), pIt = pFeed[Symbol.asyncIterator]();
  assert.deepEqual((await pIt.next()).value, snapshotOf(null, 1n));
  const pWaiting = pIt.next();
  pCaller.abort();
  assert.equal((await pWaiting).done, true);
  assert.equal(pState.closed, 1);
  assert.deepEqual(pState.cancelled, [7]);

  const nState = { closed: 0 }, nHost = await network(nState);
  const nPre = nHost.watch({ signal: AbortSignal.abort() });
  assert.equal((await nPre[Symbol.asyncIterator]().next()).done, true);
  assert.equal(nState.closed, 0, "pre-aborted network feed starts nothing");
  const nCaller = new AbortController();
  const nFeed = nHost.watch({ signal: nCaller.signal }), nIt = nFeed[Symbol.asyncIterator]();
  nState.receive(path);
  assert.deepEqual((await nIt.next()).value, statusOf(path));
  const nWaiting = nIt.next();
  nCaller.abort();
  assert.equal((await nWaiting).done, true);
  assert.equal(nState.closed, 1);
});
