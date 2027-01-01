// @lapisui/notifications on Android, what needs no device: see android-foreground.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import pkg from "../package.json" with { type: "json" };
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("only /foreground declares the service and its permissions", () => {
  assert.ok(pkg.lith.android["./foreground"]);
  for (const [entry, { permissions = [], components = [] }] of Object.entries(pkg.lith.android)) {
    assert.equal(permissions.includes("android.permission.FOREGROUND_SERVICE"), entry === "./foreground");
    assert.equal(components.some(c => c.includes("LapisService")), entry === "./foreground");
  }
});

test("an update with an icon that is still being read does not overtake the one after it", async () => {
  const state = { titles: [] };
  const { startForeground } = await importWithStubs(new URL("../src/host/foreground/android.ts", import.meta.url), {
    "../../gen/android-foreground.gen.js": `export const LapisService = { reserve(listen) { state.listen = listen; return 1; },
      start() { state.listen("started"); }, update(app, token, stop, id, title) { state.titles.push(title); }, stop() {}, cancelReservation() {} };`,
    "./android-bridge.js": "export const foregroundApplicationContext = () => ({});",
    "../icon.js": "export const iconBytes = async icon => { await new Promise(resolve => setTimeout(resolve, 20)); return new Uint8Array(); };",
  }, state);
  const service = await startForeground({ type: "dataSync", stopTitle: "Stop", notification: { id: "n", title: "0" } });
  await Promise.all([service.update({ id: "n", title: "1", icon: {} }), service.update({ id: "n", title: "2" })]);
  assert.deepEqual(state.titles, ["1", "2"]);
});
