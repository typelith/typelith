import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { buildLinuxProgram, Session, find, missing } from "../../../tests/linux-env/harness.mjs";
import { daemonPath } from "../../../tools/platform-env/linux-hw.mjs";
import { resolve } from "node:path";

const DAEMON = find("dbus-daemon");
const BLUETOOTHD = daemonPath("bluetoothd", "bluetooth");
const skip = missing([
  ["dbus-daemon", DAEMON, "put it on PATH"],
  ["busctl", find("busctl"), "systemd"],
  ["bluetoothd", BLUETOOTHD, "bluez"],
]);

for (const mode of ["dev", "release"]) {
  test(`private bluetoothd discovery (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/main.ts", mode });
    const s = new Session();
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      await s.startBus(DAEMON);
      s.env.DBUS_SYSTEM_BUS_ADDRESS = s.env.DBUS_SESSION_BUS_ADDRESS;
      s.start(BLUETOOTHD, ["-n"]);
      await s.waitName("org.bluez");
      const result = s.run(built.exe);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), process.env.LITH_BLUEZ_POWERED === "1" ? "started" : "HARDWARE_UNAVAILABLE");
    } finally { await s.stop(); built.cleanup(); }
  });
}

test("GATT writes share one acquired channel, which closes once with the connection", async () => {
  const text = (value) => ({ kind: "string", value }), path = (value) => ({ kind: "objectPath", value });
  const id = (short) => text(`0000${short}-0000-1000-8000-00805f9b34fb`);
  const objects = new Map(Object.entries({
    "/a": { "org.bluez.Adapter1": { Powered: { kind: "bool", value: true } } },
    "/a/d": { "org.bluez.Device1": { Adapter: path("/a"), Name: text("Sensor") } },
    "/a/d/s": { "org.bluez.GattService1": { Device: path("/a/d"), UUID: id("180f") } },
    "/a/d/s/c": { "org.bluez.GattCharacteristic1": { Service: path("/a/d/s"), UUID: id("2a19"), WriteAcquired: { kind: "bool", value: false } } },
  }).map(([at, interfaces]) => [at, new Map(Object.entries(interfaces).map(([name, props]) => [name, new Map(Object.entries(props))]))]));
  const log = [];
  const { scan } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus": `
      export class DBusTransport {}
      export const dbusServiceAbsent = () => false, dbusErrorName = () => undefined, platformCode = () => undefined;
      export const fds = {
        async write(fd, bytes) { state.log.push("write " + fd + " " + bytes); },
        close(fd) { state.log.push("close " + fd); },
      };`,
    "../gen/linux.dbus.gen.js": "export const DBUS_MEMBERS = {};",
    "../gen/linux.gen.js": `
      const none = async () => {};
      export const installTransport = () => {};
      export const ObjectManager = { proxy: () => ({ getManagedObjects: async () => state.objects, onInterfacesAdded: async () => ({ close: none }), close: none }) };
      export const Adapter1 = { proxy: () => ({ setDiscoveryFilter: none, startDiscovery: none, stopDiscovery: none, close: none }) };
      export const Device1 = { proxy: () => ({ connect: none, async disconnect() { state.log.push("disconnect"); }, close: none }) };
      export const GattCharacteristic1 = { proxy: () => ({ async acquireWrite() { state.log.push("acquire"); return { fd: 7, mtu: 23 }; }, close: none }) };`,
  }, { objects, log });
  const feed = await scan();
  const { value: device } = await feed[Symbol.asyncIterator]().next();
  await feed.close();
  assert.deepEqual([device.id, device.name], ["/a/d", "Sensor"]);
  const connection = await device.connect(), key = { service: "180f", characteristic: "2a19" };
  await connection.write(key, Uint8Array.of(1));
  await connection.write(key, Uint8Array.of(2, 3));
  await assert.rejects(connection.write(key, new Uint8Array(21)), { code: "TOO_LARGE" });
  assert.deepEqual(log, ["acquire", "write 7 1", "write 7 2,3"]);
  await Promise.all([connection.close(), connection.close()]);
  assert.deepEqual(log.slice(3), ["close 7", "disconnect"]);
  await assert.rejects(connection.write(key, Uint8Array.of(4)), { code: "HARDWARE_UNAVAILABLE" });
});

test("a refused request fails alone, a write with response is used where there is one, and a dropped device connects again", async () => {
  const text = value => ({ kind: "string", value }), path = value => ({ kind: "objectPath", value }), flag = value => ({ kind: "bool", value });
  const id = short => text(`0000${short}-0000-1000-8000-00805f9b34fb`);
  const map = object => new Map(Object.entries(object));
  const device = map({ Adapter: path("/a"), Connected: flag(true) });
  const objects = map({
    "/a": map({ "org.bluez.Adapter1": map({ Powered: flag(true) }) }),
    "/a/d": map({ "org.bluez.Device1": device }),
    "/a/d/s": map({ "org.bluez.GattService1": map({ Device: path("/a/d"), UUID: id("180f") }) }),
    "/a/d/s/c": map({ "org.bluez.GattCharacteristic1": map({ Service: path("/a/d/s"), UUID: id("2a19"), WriteAcquired: flag(false),
      Flags: { kind: "array", signature: "s", items: [text("read"), text("write"), text("write-without-response")] } }) }),
  });
  const state = { objects, log: [], error: undefined };
  const { scan } = await importWithStubs(new URL("../src/host/linux.ts?refused", import.meta.url), {
    "@typelith/bindgen-dbus": `
      export class DBusTransport {}
      export const dbusServiceAbsent = () => false, dbusErrorName = error => error.dbus, platformCode = () => undefined, fds = {};`,
    "../gen/linux.dbus.gen.js": "export const DBUS_MEMBERS = {};",
    "../gen/linux.gen.js": `
      const none = async () => {};
      export const installTransport = () => {};
      export const ObjectManager = { proxy: () => ({ getManagedObjects: async () => state.objects, onInterfacesAdded: async () => ({ close: none }), close: none }) };
      export const Adapter1 = { proxy: () => ({ setDiscoveryFilter: none, startDiscovery: none, stopDiscovery: none, close: none }) };
      export const Device1 = { proxy: () => ({ connect: none, disconnect: none, close: none }) };
      export const GattCharacteristic1 = { proxy: () => ({ close: none,
        async readValue() { if (state.error) throw Object.assign(new Error(), { dbus: state.error }); return new Uint8Array([1]); },
        async writeValue() { state.log.push("write with response"); } }) };`,
  }, state);
  const [found] = await (async () => { const feed = await scan(); const { value } = await feed[Symbol.asyncIterator]().next(); await feed.close(); return [value]; })();
  const key = { service: "180f", characteristic: "2a19" };
  const connection = await found.connect();
  state.error = "org.bluez.Error.NotPermitted";
  await assert.rejects(connection.read(key), { code: "INTERNAL" });
  state.error = undefined;
  assert.deepEqual(await connection.read(key), new Uint8Array([1]));
  await connection.write(key, Uint8Array.of(1));
  assert.deepEqual(state.log, ["write with response"]);
  await assert.rejects(found.connect(), { code: "SYSTEM_POLICY" });
  device.set("Connected", flag(false));
  await using again = await found.connect();
  await assert.rejects(connection.read(key), { code: "HARDWARE_UNAVAILABLE" });
});
