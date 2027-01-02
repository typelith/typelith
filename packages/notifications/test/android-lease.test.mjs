import "../../host-node/src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("the lease of a foreground service that ended neither stops nor changes the next one", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/foreground/android.ts", import.meta.url), `
    export const calls = [], service = {};
    export const LapisService_Listener = {
      implement(m) { return { ...m, ref() { return this; }, close() {}, [Symbol.dispose]() {} }; },
    };
    export const LapisService = {
      reserve(listener) {
        if (service.state) return 0;
        service.state = state => { if (state !== "started") service.state = undefined; listener.onState(state); };
        return 1;
      },
      cancelReservation() { service.state = undefined; },
      async start(...args) { calls.push("start " + args[3]); service.state("started"); },
      stop() { calls.push("stop"); service.state("app"); },
      async update(app, token, stop, id) { calls.push("update " + id); },
    };
    export const application = () => ({});
  `);
  const options = id => ({ type: "dataSync", stopTitle: "Stop", notification: { id, title: "t", body: "b", channelId: "c" } });
  const first = await host.startForeground(options("a"));
  await first.update(options("a2").notification);
  let opened = 0;
  const oneShot = options("icon");
  oneShot.notification.icon = { openStream() { opened++; throw Error("bad icon"); } };
  const overlap = host.startForeground(oneShot);
  fixture.service.state("user");
  await assert.rejects(overlap, { code: "UNSUPPORTED_OPTION" });
  assert.equal(opened, 0);
  assert.equal(await first.ended, "user");
  await assert.rejects(host.startForeground(oneShot), /bad icon/);
  assert.equal(opened, 1);
  const second = await host.startForeground(options("b"));
  await first.close();
  await first.update(options("a3").notification);
  await first.update({ ...options("old").notification, icon: { openStream() { throw Error("consumed"); } } });
  await first.update(options("").notification);
  assert.deepEqual(fixture.calls, ["start a", "update a2", "start b"]);
  await second.close();
  assert.equal(await second.ended, "app");
});
