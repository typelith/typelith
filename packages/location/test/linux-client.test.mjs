// What becomes of the GeoClue client and its signal subscriptions when a call of the service fails. The bus is stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

/** `fails`: the calls that are refused. */
async function geoclue(...fails) {
  const state = { calls: [], stopped: [], clients: 0, open: 0, fails: new Set(fails), moved: undefined };
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export const systemBus = async () => ({});`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "../gen/linux.gen.js": `
      const call = (name, result) => async () => { state.calls.push(name); if (state.fails.has(name)) throw new Error(name + " refused"); return result; };
      export class Manager {
        async getAvailableAccuracyLevel() { return 8; }
        async createClient() { await call("get")(); return "/c" + ++state.clients; }
        deleteClient = call("delete");
      }
      export class Client {
        constructor(_bus, _service, path) { this.path = path; }
        async setDesktopId() {}
        async setRequestedAccuracyLevel() {}
        start = call("start");
        async stop() { state.stopped.push(this.path); await call("stop")(); }
        async getLocation() { return "/l"; }
        onLocationUpdated(options) {
          state.calls.push("subscribe");
          if (state.fails.has("subscribe")) throw new Error("subscribe refused");
          state.open++;
          let closed = false;
          const queue = [];
          let wake;
          const close = () => {
            if (closed) return;
            closed = true;
            state.open--;
            if (wake) { const w = wake; wake = undefined; w({ done: true, value: undefined }); }
            state.calls.push("unsubscribe");
            if (state.fails.has("unsubscribe")) throw new Error("unsubscribe refused");
          };
          options?.signal?.addEventListener("abort", () => { try { close(); } catch {} }, { once: true });
          state.moved = async (oldPath, nextPath) => {
            const item = [oldPath, nextPath];
            if (wake) { const w = wake; wake = undefined; w({ done: false, value: item }); }
            else queue.push(item);
            await new Promise(r => setImmediate(r));
          };
          return {
            next() {
              if (queue.length > 0) return Promise.resolve({ done: false, value: queue.shift() });
              if (closed) return Promise.resolve({ done: true, value: undefined });
              return new Promise(resolve => { wake = resolve; });
            },
            async return() { close(); return { done: true, value: undefined }; },
            [Symbol.dispose]() { close(); },
            [Symbol.asyncIterator]() { return this; },
          };
        }
      }
      export class Location {
        async getLatitude() { return 1; }
        async getLongitude() { return 2; }
        async getAccuracy() { return 3; }
        async getTimestamp() { return [4n, 0n]; }
      }`,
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
      const feed = host.watch(), it = feed[Symbol.asyncIterator]();
      assert.equal((await it.next()).value.latitude, 1);
      await feed.close();
    })().then(() => null, error => String(error.cause ?? error));
    // A feed that is being closed has no reader left to tell how its end went
    if (refused === "unsubscribe") assert.equal(failure, null);
    else assert.match(failure, new RegExp(refused + " refused"));
    assert.deepEqual(state.calls, want, refused);
    assert.equal(state.open, 0, refused + ": no subscription is left");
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

test("positions of a long watch leave no subscriptions, and { signal } ends and deletes the client", async () => {
  const { host, state } = await geoclue();
  const ac = new AbortController();
  const feed = host.watch({ signal: ac.signal }), it = feed[Symbol.asyncIterator]();
  await it.next();
  const open = state.open;
  for (let i = 0; i < 100; i++) await state.moved("/old", "/new");
  assert.equal(state.open, open);
  ac.abort();
  assert.equal((await it.next()).done, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.open, 0);
});

test("asking for the permission or a position does not stop a watch that is running", async () => {
  const { host, state } = await geoclue();
  const feed = host.watch(), it = feed[Symbol.asyncIterator]();
  await it.next();
  await host.permission.get();
  await host.current();
  assert.ok(!state.stopped.includes("/c1") && !state.stopped.includes("/c"), `stopped: ${state.stopped}`);
  await feed.close();
});
