// What becomes of the GeoClue client and the proxies of @lapisui/location when a call of the service fails. The bus is stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

/** `fails`: the calls that are refused. */
async function geoclue(...fails) {
  const state = { calls: [], stopped: [], clients: 0, open: 0, fails: new Set(fails), moved: undefined };
  const errors = new URL("../../bindgen-dbus/src/errors.ts", import.meta.url).href;
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus": `export { dbusServiceAbsent, dbusErrorName, platformCode } from ${JSON.stringify(errors)}; export class DBusTransport {}`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "../gen/linux.dbus.gen.js": `export const DBUS_MEMBERS = {};`,
    "../gen/linux.gen.js": `
      export function installTransport() {}
      const call = (name, result) => async (...args) => { state.calls.push(name); if (state.fails.has(name)) throw new Error(name + " refused"); return result; };
      const proxy = members => ({ proxy: () => { state.open++; const close = async () => { state.open--; }; return { ...members, close, [Symbol.asyncDispose]: close }; } });
      // As GeoClue does: GetClient gives a caller one client, CreateClient a new one each time.
      export const Manager = proxy({ getAvailableAccuracyLevel: async () => 8, getClient: call("get", "/c"), createClient: async () => (await call("get")(), "/c" + ++state.clients), deleteClient: call("delete") });
      export const Client = { proxy: (bus, name, path) => proxy({ setDesktopId: async () => {}, setRequestedAccuracyLevel: async () => {}, start: call("start"),
        stop: async () => { state.stopped.push(path); await call("stop")(); }, getLocation: async () => "/l",
        onLocationUpdated: async listener => { await call("subscribe")(); state.moved = listener; return { close: call("unsubscribe") }; } }).proxy() };
      export const Location = proxy({ getLatitude: async () => 1, getLongitude: async () => 2, getAccuracy: async () => 3, getTimestamp: async () => ({ f0: 4n, f1: 0n }) });`,
  }, state);
  return { host, state };
}

test("a watch whose start, subscription or end is refused still deletes its client", async () => {
  for (const [refused, want] of [
    ["start", ["get", "start", "delete"]],
    ["subscribe", ["get", "start", "subscribe", "stop", "delete"]],
    ["unsubscribe", ["get", "start", "subscribe", "unsubscribe", "stop", "delete"]],
  ]) {
    const { host, state } = await geoclue(refused);
    const failure = await (async () => {
      const feed = await host.watch(), it = feed[Symbol.asyncIterator]();
      assert.equal((await it.next()).value.latitude, 1);
      await feed.close();
    })().then(() => null, error => String(error.cause ?? error));
    // A feed that is being closed has no reader left to tell how its end went
    if (refused === "unsubscribe") assert.equal(failure, null);
    else assert.match(failure, new RegExp(refused + " refused"));
    assert.deepEqual(state.calls, want, refused);
    assert.equal(state.open, 0, refused + ": no proxy is left");
  }
});

test("current() deletes its client when leaving the subscription fails", async () => {
  const { host, state } = await geoclue("unsubscribe");
  await assert.rejects(host.current(), { code: "INTERNAL" });
  assert.deepEqual(state.calls, ["get", "subscribe", "start", "unsubscribe", "stop", "delete"]);
  assert.equal(state.open, 0);
  const none = await geoclue("get");
  await assert.rejects(none.host.current(), { code: "INTERNAL" });
  assert.equal(none.state.open, 0);
});

test("positions of a long watch leave no proxies", async () => {
  const { host, state } = await geoclue();
  const feed = await host.watch(), it = feed[Symbol.asyncIterator]();
  await it.next();
  const open = state.open;
  for (let i = 0; i < 100; i++) await state.moved("/old", "/new");
  assert.equal(state.open, open);
  await feed.close();
  assert.equal(state.open, 0);
});

test("asking for the permission or a position does not stop a watch that is running", async () => {
  const { host, state } = await geoclue();
  const feed = await host.watch(), it = feed[Symbol.asyncIterator]();
  await it.next();
  await host.getPermission();
  await host.current();
  assert.ok(!state.stopped.includes("/c1") && !state.stopped.includes("/c"), `stopped: ${state.stopped}`);
  await feed.close();
});
