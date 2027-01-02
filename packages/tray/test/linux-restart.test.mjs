import { testBusRestart } from "../../lapis-capability-types/test/support/bus-restart.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

async function start(bus) {
  const { createTray } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => state.openBus();`,
    "../gen/linux.gen.js": `
      export class DBus {
        nameHasOwner = () => state.nameHasOwner();
        onNameOwnerChanged = opts => {
          const done = Promise.withResolvers();
          const stop = () => done.resolve({ done: true, value: undefined });
          opts?.signal?.addEventListener("abort", stop);
          return { next: () => done.promise, return: async () => (stop(), { done: true, value: undefined }), [Symbol.dispose]: stop, [Symbol.asyncIterator]() { return this; } };
        };
      }
      export class StatusNotifierWatcher {
        async registerStatusNotifierItem(name) { state.registrations.push(name); }
      }`,
    "./linux-menu.js": `export class MenuModel { entries = []; revision = 1; }`,
    "lith:fs": `export const mkdtemp = async () => "/tray", writeFile = async () => {}, rm = async () => {};`,
  }, bus);
  bus.registrations = [];
  return createTray({ icon: { openStream: async () => new Blob(["icon"]).stream() } });
}

testBusRestart("the tray", start, "requestName");
testBusRestart("the tray", start, "nameHasOwner");
