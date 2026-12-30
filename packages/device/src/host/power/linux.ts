// Linux: UPower's DisplayDevice on the system bus (org.freedesktop.UPower) for level and charging, and
// power-profiles-daemon for the thermal hint; keepAwake is in linux-keepawake.ts (XDG Inhibit portal, no fd).
// The proxies come from ../../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/*.xml) and run through @typelith/bindgen-dbus.
import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Device, PowerProfiles, Properties, type DBusValue } from "../../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { SYSTEM, busError } from "../linux-dbus.js";
import { chargingOf, levelOf, thermalOf } from "./linux-map.js";
import { keepAwake } from "./linux-keepawake.js";

export { keepAwake };

const UPOWER = "org.freedesktop.UPower";
const DISPLAY_DEVICE = "/org/freedesktop/UPower/devices/DisplayDevice";
const UPOWER_DEVICE = "org.freedesktop.UPower.Device";
const PPD = "net.hadess.PowerProfiles";
const PPD_PATH = "/net/hadess/PowerProfiles";
const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";

async function thermal(): Promise<Contract.PowerStatus["thermal"]> {
  try {
    return thermalOf(await PowerProfiles.proxy(SYSTEM, PPD, PPD_PATH).getPerformanceDegraded());
  } catch {
    return "unknown"; // no power-profiles-daemon: nothing to read
  }
}

async function snapshot(): Promise<Contract.PowerStatus> {
  try {
    const display = Device.proxy(SYSTEM, UPOWER, DISPLAY_DEVICE);
    const [present, percentage, state] = await Promise.all([display.getIsPresent(), display.getPercentage(), display.getState()]);
    return { batteryLevel: levelOf(present, percentage), charging: chargingOf(present, state), thermal: await thermal() };
  } catch (error) {
    throw busError(error);
  }
}

export async function powerStatus() {
  return snapshot();
}
powerStatus satisfies typeof Contract.powerStatus;

export function watchPower() {
  return latest<Contract.PowerStatus>(async (emit, signal) => {
    const matches: { close(): Promise<void> }[] = [];
    const refresh = async () => {
      if (!signal.aborted) emit(await snapshot());
    };
    const on = (iface: string, names: readonly string[], destination: string, path: string) =>
      Properties.proxy(SYSTEM, destination, path).onPropertiesChanged(async (name: string, changed: ReadonlyMap<string, DBusValue>, invalidated: ReadonlyArray<string>) => {
        if (name === iface && names.some(n => changed.has(n) || invalidated.includes(n))) await refresh();
      });
    try {
      // Subscribe before the first read so a change in between is not lost.
      try {
        matches.push(await on(UPOWER_DEVICE, ["Percentage", "State", "IsPresent"], UPOWER, DISPLAY_DEVICE));
      } catch (error) {
        throw busError(error);
      }
      try {
        matches.push(await on(PPD, ["PerformanceDegraded"], PPD, PPD_PATH));
      } catch { /* no power-profiles-daemon: level and charging still follow UPower */ }
      await refresh();
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      for (const m of matches) await m.close();
    }
  });
}
watchPower satisfies typeof Contract.watchPower;
