import { testBusRestart } from "../../lapis-capability-types/test/support/bus-restart.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const wire = new URL("../../bindgen-dbus/src/wire.ts", import.meta.url).href;
async function start(bus) {
  const { createTray } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus": `
      export { Out } from ${JSON.stringify(wire)};
      export class DBusError extends Error {}
      export class DBusTransport {
        exportObjects(bus, handler) { return state.exportObjects(bus, handler); }
        async close() { state.owner = null; }
      }
      export const dbusServiceAbsent = () => false, platformCode = () => null;`,
    "../gen/linux.dbus.gen.js": `export const DBUS_MEMBERS = {};`,
    "../gen/linux.dbus-export.gen.js": `export const DBUS_EXPORT_DECLS = {};`,
    "../gen/linux.gen.js": `
      export const installTransport = () => {}, DBus = { proxy: () => state };
      export const StatusNotifierWatcher = { proxy: () => ({
        async registerStatusNotifierItem(name) { state.registrations.push(name); }
      }) };`,
    "./linux-menu.js": `export class MenuModel { entries = []; revision = 1; }`,
    "lith:fs": `export const mkdtemp = async () => "/tray", writeFile = async () => {}, rm = async () => {};`,
  }, bus);
  bus.registrations = [];
  bus.onNameOwnerChanged = async () => {};
  return createTray({ icon: { openStream: async () => new Blob(["icon"]).stream() } });
}

testBusRestart("the tray", start, "requestName");
testBusRestart("the tray", start, "nameHasOwner");
