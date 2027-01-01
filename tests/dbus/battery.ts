// What `lith bindgen dbus --ffi` writes for the description of a real service (upower.gen.ts), against a battery that this program exports itself.
import { dbus } from "lith:ffi";
import { Device, Properties } from "./upower.gen.js";

const INTERFACE = "org.freedesktop.UPower.Device", PATH = "/org/freedesktop/UPower/devices/battery_BAT0";
using server = await dbus.session();
using battery = server.export(PATH, INTERFACE, {
  methods: {
    Refresh: { arguments: [], return: "", call() { battery.set("Percentage", 80.5); } },
    GetHistory: { arguments: ["s", "u", "u"], return: "a(udu)", call(type, timespan): [number, number, number][] { return type === "charge" ? [[timespan, 81, 2], [timespan + 1, 80.5, 2]] : []; } },
  },
  properties: { Percentage: { type: "d", value: 81 }, TimeToEmpty: { type: "x", value: 5400 }, IsPresent: { type: "b", value: true }, Model: { type: "s", value: "DELL 0FDRT" } },
});

using bus = await dbus.session();
const device = new Device(bus, server.uniqueName, PATH);
console.log(await device.getModel(), await device.getIsPresent(), await device.getTimeToEmpty(), await device.getPercentage());

using changes = new Properties(bus, server.uniqueName, PATH).onPropertiesChanged();
await device.refresh();
for await (const [name, changed] of changes) {
  console.log(name, changed.get("Percentage")?.get("d"));
  break;
}
const history: [number, number, number][] = await device.getHistory("charge", 60, 2);
for (const [time, value, state] of history) console.log(time, value, state);
