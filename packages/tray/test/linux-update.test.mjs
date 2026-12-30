// The Linux tray over a bus in memory: an update that fails at any step leaves no part of itself behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const wire = new URL("../../bindgen-dbus/src/wire.ts", import.meta.url).href;
// linux-menu.ts and linux-wire.ts write through @typelith/bindgen-dbus, whose index binds native modules that exist only inside a lith build; its wire format does not.
registerHooks({ resolve: (specifier, context, next) => specifier === "@typelith/bindgen-dbus" && context.parentURL?.includes("/tray/src/host/linux-") ? { url: "data:text/javascript," + encodeURIComponent(`export * from ${JSON.stringify(wire)}; export class DBusError extends Error {}`), shortCircuit: true } : next(specifier, context) });
const text = bytes => new TextDecoder().decode(bytes);
const icon = name => ({ mimeType: "image/png", openStream: async () => new Blob([name]).stream() });

async function bus() {
  const state = { shown: new Map(), signals: [], steps: 0, failAt: -1 };
  const step = () => { if (state.steps++ === state.failAt) throw new Error("the bus is away"); };
  state.exporter = {
    register() {}, unregister() {}, close() {},
    setProperty(path, iface, name, signature, value) { step(); state.shown.set(iface.split(".").at(-1) + "." + name, text(value)); },
    emit(path, iface, name) { step(); state.signals.push(name); },
  };
  const dbus = `
    export * from ${JSON.stringify(wire)}; export class DBusError extends Error {}
    export class DBusTransport { exportObjects() { return state.exporter; } async close() {} }
    export const dbusServiceAbsent = () => false, platformCode = () => null;`;
  const { createTray } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus": dbus,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app", republish = async () => {};`,
    "../gen/linux.dbus.gen.js": `export const DBUS_MEMBERS = {};`,
    "../gen/linux.dbus-export.gen.js": `export const DBUS_EXPORT_DECLS = {};`,
    "../gen/linux.gen.js": `export const DBus = { proxy: () => ({ async onNameOwnerChanged() {}, async requestName() { return 1; }, async nameHasOwner() { return false; }, async releaseName() {} }) }, StatusNotifierWatcher = {}, installTransport = () => {};`,
  }, state);
  return { createTray, state };
}

test("the loaded icon is published even if opening the stream removes it from the options", async () => {
  const { createTray, state } = await bus();
  const tray = await createTray({ icon: icon("first") });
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
  const { createTray, state } = await bus();
  const item = id => ({ id, title: id });
  const tray = await createTray({ icon: icon("first"), title: "Old", tooltip: "tip", menu: [item("a")] });
  const dir = state.shown.get("StatusNotifierItem.IconThemePath").slice(8), files = () => readdirSync(dir).length;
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
  await tray.close();
});
