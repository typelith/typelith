import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("on Linux watchLocale does not emit on subscribe and only emits subsequent changes until closed", async () => {
  const state = {
    clock: "24h",
    zone: "Europe/Berlin",
    closed: 0,
    onSetting: null,
    onProps: null,
  };
  const { watchLocale } = await importWithStubs(new URL("../src/host/linux-locale.ts", import.meta.url), {
    "lith:process": `export const env = { LANG: "de_DE.UTF-8" };`,
    "./linux-dbus.js": `export const SESSION = {}, SYSTEM = {};`,
    "../gen/linux.gen.js": `
      export const locale1 = { proxy: () => ({ getLocale: async () => [] }) };
      export const timedate1 = { proxy: () => ({ getTimezone: async () => state.zone }) };
      export const Settings = {
        proxy: () => ({
          readOne: async () => ({ kind: "string", value: state.clock }),
          onSettingChanged: async (cb) => { state.onSetting = cb; return { close: async () => { state.closed++; } }; },
        }),
      };
      export const Properties = {
        proxy: () => ({
          onPropertiesChanged: async (cb) => { state.onProps = cb; return { close: async () => { state.closed++; } }; },
        }),
      };`,
  }, state);

  const feed = watchLocale();
  const it = feed[Symbol.asyncIterator]();
  let settled = false;
  const first = it.next().then((r) => { settled = true; return r; });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "watchLocale must not emit current locale on subscribe");

  // Unchanged signal produces no emission
  await state.onSetting("org.gnome.desktop.interface", "clock-format");
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false);

  // Actual clock-format change emits
  state.clock = "12h";
  await state.onSetting("org.gnome.desktop.interface", "clock-format");
  const r1 = await first;
  assert.equal(r1.done, false);
  assert.equal(r1.value.hour24, false);

  // Timezone change emits
  state.zone = "America/New_York";
  const second = it.next();
  await state.onProps("org.freedesktop.timedate1", new Map([["Timezone", { kind: "string", value: state.zone }]]), []);
  const r2 = await second;
  assert.equal(r2.value.timeZone, "America/New_York");

  const done = it.next();
  await feed.close();
  assert.equal((await done).done, true);
  assert.equal(state.closed, 2);
});
