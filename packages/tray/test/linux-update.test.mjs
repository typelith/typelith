// The Linux tray over a bus in memory: an update that fails at any step leaves no part of itself behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const icon = name => ({ mimeType: "image/png", openStream: async () => new Blob([name]).stream() });

async function bus() {
  const state = { shown: new Map(), signals: [], steps: 0, failAt: -1 };
  const step = () => { if (state.steps++ === state.failAt) throw new Error("the bus is away"); };
  const fakeBus = {
    closed: false,
    export(_path, iface, def) {
      const short = iface.split(".").at(-1);
      for (const [name, prop] of Object.entries(def.properties ?? {})) state.shown.set(`${short}.${name}`, prop.value);
      const closed = Promise.withResolvers();
      return {
        closed: closed.promise,
        set(name, value) { step(); state.shown.set(`${short}.${name}`, value); },
        emit(name) { step(); state.signals.push(name); },
        close() { closed.resolve(); },
        [Symbol.dispose]() { this.close(); },
      };
    },
    async requestName(name) { return { name, async release() {} }; },
  };
  state.bus = fakeBus;
  const { open } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => state.bus;`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app", republish = async () => {};`,
    "../gen/linux.gen.js": `
      export class DBus {
        nameHasOwner = async () => false;
        onNameOwnerChanged = opts => {
          const done = Promise.withResolvers();
          const stop = () => done.resolve({ done: true, value: undefined });
          opts?.signal?.addEventListener("abort", stop);
          return { next: () => done.promise, return: async () => (stop(), { done: true, value: undefined }), [Symbol.dispose]: stop, [Symbol.asyncIterator]() { return this; } };
        };
      }
      export class StatusNotifierWatcher {}`,
  }, state);
  return { open, state };
}

test("the loaded icon is published even if opening the stream removes it from the options", async () => {
  const { open, state } = await bus();
  const tray = await open({ icon: icon("first") });
  const name = () => state.shown.get("StatusNotifierItem.IconName");
  const first = name();
  const options = {};
  const source = { mimeType: "image/png", openStream() {
    delete options.icon;
    return icon("next").openStream();
  } };
  try {
    options.icon = source;
    await tray.update(options);
    assert.notEqual(name(), first);
    assert.deepEqual(state.signals, ["NewIcon"]);
    const published = name();
    options.icon = source;
    state.failAt = state.steps + 1; // IconName was set before the next property failed
    await assert.rejects(tray.update(options));
    assert.equal(name(), published);
    assert.deepEqual(state.signals, ["NewIcon", "NewIcon"]);
  } finally {
    await tray.close();
  }
});

test("a refused update changes neither what the item shows nor what a later update shows", async () => {
  const { open, state } = await bus();
  const item = id => ({ id, title: id });
  const tray = await open({ icon: icon("first"), title: "Old", tooltip: "tip", menu: [item("a")] });
  const dir = state.shown.get("StatusNotifierItem.IconThemePath"), files = () => readdirSync(dir).length;
  const before = new Map(state.shown);
  const change = { icon: icon("second"), title: "New", tooltip: "other", menu: [], menuOnLeftClick: true };
  let refused = 0;
  for (; ; refused++) {
    state.steps = 0;
    state.failAt = refused;
    const error = await tray.update(change).then(() => null, e => e);
    if (error === null) break;
    assert.deepEqual(state.shown, before, `step ${refused}`);
    assert.equal(files(), 1);
    state.failAt = -1;
    await tray.update({ tooltip: "tip" });
    assert.deepEqual(state.shown, before, `a later update, after step ${refused}`);
  }
  assert.ok(refused >= 9, `every property and signal was refused once: ${refused}`);
  assert.match(state.shown.get("StatusNotifierItem.Title"), /New$/);
  assert.match(state.shown.get("StatusNotifierItem.Menu"), /\/$/);

  const caller = new AbortController();
  const events = tray.events({ signal: caller.signal })[Symbol.asyncIterator]();
  const waiting = events.next();
  caller.abort();
  assert.equal((await waiting).done, true);
  assert.equal((await tray.events({ signal: AbortSignal.abort() })[Symbol.asyncIterator]().next()).done, true);
  await tray.close();
});

test("a second isolate claiming the process tray name gets UNSUPPORTED_OPTION, including after reopen", async () => {
  const { dbus } = await import("lith:ffi");
  const claimed = new Set();
  const makeIsolate = async tag => {
    const state = {
      bus: {
        closed: false,
        export() {
          const closed = Promise.withResolvers();
          return { closed: closed.promise, set() {}, emit() {}, close() { closed.resolve(); } };
        },
        async requestName(name) {
          if (claimed.has(name)) throw new dbus.DBusError("dev.typelith.Error.NameTaken", `Another program has the name ${name}`);
          claimed.add(name);
          return { name, async release() { claimed.delete(name); } };
        },
      },
    };
    return importWithStubs(new URL(`../src/host/linux.ts?${tag}`, import.meta.url), {
      "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => state.bus;`,
      "@typelith/bindgen-dbus/service": `export const programName = () => "app", republish = async () => {};`,
      "../gen/linux.gen.js": `
        export class DBus {
          nameHasOwner = async () => false;
          onNameOwnerChanged = opts => {
            const done = Promise.withResolvers();
            const stop = () => done.resolve({ done: true, value: undefined });
            opts?.signal?.addEventListener("abort", stop);
            return { next: () => done.promise, return: async () => (stop(), { done: true, value: undefined }), [Symbol.dispose]: stop, [Symbol.asyncIterator]() { return this; } };
          };
        }
        export class StatusNotifierWatcher {}`,
    }, state);
  };
  const first = await makeIsolate("iso1");
  const second = await makeIsolate("iso2");
  const tray1 = await first.open({ icon: icon("a") });
  await assert.rejects(second.open({ icon: icon("b") }), { code: "UNSUPPORTED_OPTION" });
  await tray1.close();
  // After closing and reopening in isolate 1, isolate 2 must still collide and get UNSUPPORTED_OPTION.
  const tray2 = await first.open({ icon: icon("c") });
  await assert.rejects(second.open({ icon: icon("d") }), { code: "UNSUPPORTED_OPTION" });
  await tray2.close();
  const tray3 = await second.open({ icon: icon("e") });
  await tray3.close();
});
