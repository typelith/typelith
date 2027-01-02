// Linux: UPower's DisplayDevice on the system bus (org.freedesktop.UPower) for level and charging, and
// power-profiles-daemon for the thermal hint; keepAwake is in linux-keepawake.ts (XDG Inhibit portal, no fd).
// The classes come from ../../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/*.xml).
import type * as Contract from "../../power/contract.ts";
import type { dbus } from "lith:ffi";
import { latest } from "@lapisui/capability-types/feed";
import { busError } from "@typelith/bindgen-dbus/errors";
import { systemBus } from "@typelith/bindgen-dbus/bus";
import { Device, PowerProfiles, Properties } from "../../gen/linux.gen.js";
import { chargingOf, levelOf, thermalOf } from "./linux-map.js";
import { keepAwake } from "./linux-keepawake.js";

export { keepAwake };

const UPOWER = "org.freedesktop.UPower";
const DISPLAY_DEVICE = "/org/freedesktop/UPower/devices/DisplayDevice";
const UPOWER_DEVICE = "org.freedesktop.UPower.Device";
const PPD = "net.hadess.PowerProfiles";
const PPD_PATH = "/net/hadess/PowerProfiles";

async function thermal(bus: dbus.Bus): Promise<Contract.PowerStatus["thermal"]> {
  try {
    return thermalOf(await new PowerProfiles(bus, PPD, PPD_PATH).getPerformanceDegraded());
  } catch {
    return "unknown"; // no power-profiles-daemon: nothing to read
  }
}

async function snapshot(bus: dbus.Bus): Promise<Contract.PowerStatus> {
  const display = new Device(bus, UPOWER, DISPLAY_DEVICE);
  const [present, percentage, state] = await Promise.all([display.getIsPresent(), display.getPercentage(), display.getState()]);
  return { batteryLevel: levelOf(present, percentage), charging: chargingOf(present, state), thermal: await thermal(bus) };
}

export async function status() {
  try {
    return await snapshot(await systemBus());
  } catch (error) {
    throw busError(error);
  }
}
status satisfies typeof Contract.status;

export function watch(opts?: { signal?: AbortSignal }) {
  return latest<Contract.PowerStatus>(async (emit, signal) => {
    try {
      const bus = await systemBus();
      const refresh = async () => {
        if (!signal.aborted) emit(await snapshot(bus));
      };
      // Subscribe before the first read so a change in between is not lost.
      using upower = new Properties(bus, UPOWER, DISPLAY_DEVICE).onPropertiesChanged({ signal });
      using ppd = new Properties(bus, PPD, PPD_PATH).onPropertiesChanged({ signal });
      await refresh();
      const watch = async (
        changes: dbus.Signals<[string, Map<string, dbus.Variant>, string[]]>,
        iface: string,
        names: readonly string[],
      ) => {
        for await (const [name, changed, invalidated] of changes) {
          if (name === iface && names.some(n => changed.has(n) || invalidated.includes(n))) await refresh();
        }
      };
      // No power-profiles-daemon: level and charging still follow UPower.
      await Promise.all([
        watch(upower, UPOWER_DEVICE, ["Percentage", "State", "IsPresent"]),
        watch(ppd, PPD, ["PerformanceDegraded"]).catch(() => {}),
      ]);
    } catch (error) {
      throw busError(error);
    }
  }, opts?.signal);
}
watch satisfies typeof Contract.watch;
