// Linux: iio-sensor-proxy (net.hadess.SensorProxy on the system bus). The service offers the accelerometer only
// as a screen orientation (AccelerometerOrientation) and an ambient-light level. Raw samples and steps come from the
// kernel's IIO devices, which nothing reads yet: openAccelerometer / openGyroscope / openAttitude and watchSteps are
// NOT_IMPLEMENTED, and
// watchOrientation() is the property, claimed for as long as the feed is open (the claim is the program's bus connection).
// A feed whose service is not there fails with UNSUPPORTED_OS, one whose machine has no accelerometer with
// HARDWARE_UNAVAILABLE. The classes come from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";
import { systemBus } from "@typelith/bindgen-dbus/bus";
import { busError } from "@typelith/bindgen-dbus/errors";
import { Properties, SensorProxy } from "../gen/linux.gen.js";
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

export function watchOrientation(opts?: { signal?: AbortSignal }): Feed<Contract.Orientation> {
  return latest<Contract.Orientation>(async (emit, signal) => {
    let claimed: SensorProxy | undefined;
    try {
      const bus = await systemBus();
      const proxy = new SensorProxy(bus, DEST, PATH);
      if (!await proxy.getHasAccelerometer()) throw new PlatformError("HARDWARE_UNAVAILABLE", "no accelerometer");
      if (signal.aborted) return;
      let last: Contract.Orientation | null = null;
      const report = (value: string) => {
        const orientation = orientationOf(value);
        // the service also announces changes of other properties and repeats a value: only a new orientation is news
        if (orientation !== null && orientation !== last && !signal.aborted) {
          last = orientation;
          emit(orientation);
        }
      };
      // Subscribe before the claim and the first read: nothing the service says in between is lost.
      using changes = new Properties(bus, DEST, PATH).onPropertiesChanged({ signal });
      claims++;
      claimed = proxy;
      await proxy.claimAccelerometer();
      report(await proxy.getAccelerometerOrientation());
      for await (const [iface, changed, invalidated] of changes) {
        if (iface !== DEST) continue;
        const next = changed.get("AccelerometerOrientation");
        if (next !== undefined) report(next.get("s"));
        else if (invalidated.includes("AccelerometerOrientation")) report(await proxy.getAccelerometerOrientation());
      }
    } catch (error) {
      throw busError(error);
    } finally {
      if (claimed !== undefined && --claims === 0) await claimed.releaseAccelerometer().catch(() => {});
    }
  }, opts?.signal);
}
watchOrientation satisfies typeof Contract.watchOrientation;

export function watchSteps(opts?: { signal?: AbortSignal }): Feed<Contract.StepReading> {
  return latest<Contract.StepReading>(async () => {
    throw new PlatformError("NOT_IMPLEMENTED", "the step counter (IIO)");
  }, opts?.signal);
}
watchSteps satisfies typeof Contract.watchSteps;
