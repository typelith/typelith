import { test } from "node:test";
import assert from "node:assert/strict";
import { dbus } from "../../lapis-capability-types/test/support/dbus-shim.mjs";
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
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({}), systemBus = async () => ({});`,
    "../gen/linux.gen.js": `
      import { dbus } from "lith:ffi";
      function stream(bind, opts) {
        const queue = [], waiting = [];
        let ended = false, disposed = false;
        const stop = () => {
          if (disposed) return;
          disposed = true;
          ended = true;
          state.closed++;
          for (const w of waiting.splice(0)) w.resolve({ done: true, value: undefined });
        };
        opts?.signal?.addEventListener("abort", stop);
        bind(async (...args) => {
          if (ended) return;
          if (waiting.length > 0) waiting.shift().resolve({ done: false, value: args });
          else queue.push(args);
          await new Promise(r => setImmediate(r));
        });
        return {
          next() {
            if (queue.length > 0) return Promise.resolve({ done: false, value: queue.shift() });
            if (ended) return Promise.resolve({ done: true, value: undefined });
            const w = Promise.withResolvers();
            waiting.push(w);
            return w.promise;
          },
          async return() { stop(); return { done: true, value: undefined }; },
          [Symbol.dispose]: stop,
          [Symbol.asyncIterator]() { return this; },
        };
      }
      export class locale1 { getLocale = async () => []; }
      export class timedate1 { getTimezone = async () => state.zone; }
      export class Settings {
        readOne = async () => dbus.variant("s", state.clock);
        onSettingChanged = opts => stream(fn => { state.onSetting = fn; }, opts);
      }
      export class Properties {
        onPropertiesChanged = opts => stream(fn => { state.onProps = fn; }, opts);
      }`,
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
  await state.onProps("org.freedesktop.timedate1", new Map([["Timezone", dbus.variant("s", state.zone)]]), []);
  const r2 = await second;
  assert.equal(r2.value.timeZone, "America/New_York");

  const done = it.next();
  await feed.close();
  assert.equal((await done).done, true);
  assert.equal(state.closed, 2);
});
