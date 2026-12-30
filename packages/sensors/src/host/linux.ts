// Linux: iio-sensor-proxy (net.hadess.SensorProxy on the system bus). The service offers the accelerometer only
// as a screen orientation (AccelerometerOrientation) and an ambient-light level. Raw samples and steps come from the
// kernel's IIO devices, which nothing reads yet: openAccelerometer / openGyroscope / openAttitude and pedometerSteps are
// NOT_IMPLEMENTED, and
// orientations() is the property, claimed for as long as the feed is open (the claim is the program's bus connection).
// A feed whose service is not there fails with UNSUPPORTED_OS, one whose machine has no accelerometer with
// HARDWARE_UNAVAILABLE. The proxies come from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { Properties, SensorProxy, type DBusValue } from "../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { SYSTEM, busError } from "./linux-dbus.js";
import { orientationOf } from "./linux-map.js";

const DEST = "net.hadess.SensorProxy";
const PATH = "/net/hadess/SensorProxy";

async function unwritten(): Promise<never> {
  throw new PlatformError("NOT_IMPLEMENTED", "raw IMU samples (IIO); net.hadess.SensorProxy exposes orientation only");
}

export const openAccelerometer: typeof Contract.openAccelerometer = unwritten;
export const openGyroscope: typeof Contract.openGyroscope = unwritten;
export const openAttitude: typeof Contract.openAttitude = unwritten;

/** Feeds that use the accelerometer. The claim belongs to the bus connection, not to a feed: only the last one gives it back. */
let claims = 0;

export function orientations(): Feed<Contract.Orientation> {
  return latest<Contract.Orientation>(async (emit, signal) => {
    let claimed: SensorProxy | undefined;
    let match: { close(): Promise<void> } | undefined;
    try {
      const proxy = SensorProxy.proxy(SYSTEM, DEST, PATH);
      if (!await proxy.getHasAccelerometer()) throw new PlatformError("HARDWARE_UNAVAILABLE", "no accelerometer");
      let last: Contract.Orientation | null = null;
      const read = async () => {
        const orientation = orientationOf(await proxy.getAccelerometerOrientation());
        // the service also announces changes of other properties and repeats a value: only a new orientation is news
        if (orientation !== null && orientation !== last && !signal.aborted) {
          last = orientation;
          emit(orientation);
        }
      };
      // Subscribe before the claim and the first read: nothing the service says in between is lost.
      match = await Properties.proxy(SYSTEM, DEST, PATH).onPropertiesChanged(async (iface: string, changed: ReadonlyMap<string, DBusValue>, invalidated: ReadonlyArray<string>) => {
        if (iface === DEST && (changed.has("AccelerometerOrientation") || invalidated.includes("AccelerometerOrientation"))) await read();
      });
      claims++;
      claimed = proxy;
      await proxy.claimAccelerometer();
      await read();
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } catch (error) {
      throw busError(error);
    } finally {
      await match?.close().catch(() => {});
      if (claimed !== undefined && --claims === 0) await claimed.releaseAccelerometer().catch(() => {});
    }
  });
}
orientations satisfies typeof Contract.orientations;

export function pedometerSteps(): Feed<Contract.StepReading> {
  return latest<Contract.StepReading>(async () => {
    throw new PlatformError("NOT_IMPLEMENTED", "the step counter (IIO)");
  });
}
pedometerSteps satisfies typeof Contract.pedometerSteps;
