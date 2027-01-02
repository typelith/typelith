import assert from "node:assert/strict";
import { testBusRestart } from "../../lapis-capability-types/test/support/bus-restart.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

testBusRestart("the primary instance", async bus => {
  const { acquireSingleInstance } = await importWithStubs(new URL("../src/host/linux-instance.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export const sessionBus = async () => state.openBus();`,
    "@typelith/bindgen-dbus/errors": `export const busError = e => e, dbusErrorName = () => null;`,
    "lith:crypto": `export const hash = () => { throw new Error("unexpected hash of a valid app id"); }, toHex = String;`,
    "../gen/linux.gen.js": `export class Instance {}`,
    "./linux-files.js": `export const appInfo = () => ({ id: "org.lapis.Test" }), launchPath = () => "/", launched = () => {};`,
  }, bus);
  const handle = await acquireSingleInstance();
  assert.equal(handle.isPrimary, true);
  return handle;
}, "requestName");
