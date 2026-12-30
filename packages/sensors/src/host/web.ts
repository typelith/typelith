import type * as Contract from "../contract.d.ts";
import { type Feed, PlatformError, unsupported, webError } from "@lapisui/capability-types";

interface Sensor extends EventTarget {
  start(): void;
  stop(): void;
  timestamp: number | null;
  x: number | null;
  y: number | null;
  z: number | null;
  quaternion?: readonly number[] | null;
}
type SensorKind = "Accelerometer" | "Gyroscope" | "RelativeOrientationSensor";
type SensorConstructor = new (options: { frequency: number; referenceFrame: "device" }) => Sensor;

async function open<T>(kind: SensorKind, options: Contract.SensorOptions = {},
  copy: (sensor: Sensor, out: T) => boolean): Promise<Contract.HighFreqSensor<T>> {
  const Sensor = (globalThis as Partial<Record<SensorKind, SensorConstructor>>)[kind];
  if (!Sensor) unsupported();
  const frequency = options.hz ?? 60;
  if (!Number.isFinite(frequency) || frequency <= 0) throw new PlatformError("UNSUPPORTED_OPTION");
  try {
    const sensor = new Sensor({ frequency, referenceFrame: "device" });
    let closed = false;
    let failure: PlatformError | undefined;
    const events = new AbortController();
    async function close() {
      if (closed) return;
      closed = true;
      events.abort();
      sensor.stop();
    }
    try {
      await new Promise<void>((resolve, reject) => {
        sensor.addEventListener("activate", () => resolve(), { once: true, signal: events.signal });
        sensor.addEventListener("error", e => {
          failure = webError((e as Event & { error: Error }).error);
          reject(failure);
          void close();
        }, { signal: events.signal });
        sensor.start();
      });
    } catch (e) { await close(); throw e; }
    return {
      close, [Symbol.asyncDispose]: close,
      readLatest(out) {
        if (failure) throw failure;
        return !closed && sensor.timestamp !== null && copy(sensor, out);
      },
    };
  } catch (e) { throw webError(e); }
}
function vector(s: Sensor, out: Contract.VectorSample) {
  if (s.x === null || s.y === null || s.z === null) return false;
  out.timestampNs = BigInt(Math.round(s.timestamp! * 1e6));
  out.x = s.x; out.y = s.y; out.z = s.z;
  return true;
}
export function openAccelerometer(options?: Contract.SensorOptions) { return open("Accelerometer", options, vector); }
export function openGyroscope(options?: Contract.SensorOptions) { return open("Gyroscope", options, vector); }
export function openAttitude(options?: Contract.SensorOptions) {
  return open("RelativeOrientationSensor", options, (s, out: Contract.AttitudeSample) => {
    const q = s.quaternion;
    if (!q) return false;
    const [x, y, z, w] = q;
    if (x === undefined || y === undefined || z === undefined || w === undefined) return false;
    out.timestampNs = BigInt(Math.round(s.timestamp! * 1e6));
    out.x = x; out.y = y; out.z = z; out.w = w;
    return true;
  });
}
export function orientations(): Feed<Contract.Orientation> {
  const orientation = globalThis.screen?.orientation ?? unsupported();
  let closed = false;
  let latest: Contract.Orientation | undefined = orientation.type;
  let wake: (() => void) | undefined;
  let subscribed = false;
  function change() { latest = orientation.type; wake?.(); }
  orientation.addEventListener("change", change);
  async function close() {
    closed = true;
    orientation.removeEventListener("change", change);
    wake?.();
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *[Symbol.asyncIterator]() {
      if (subscribed) throw new PlatformError("UNSUPPORTED_OPTION");
      subscribed = true;
      try {
        while (!closed) {
          if (latest === undefined) await new Promise<void>(resolve => { wake = resolve; });
          if (closed) return;
          const value = latest!;
          latest = undefined;
          yield value;
        }
      } finally { await close(); }
    },
  };
}
export const pedometerSteps = unsupported;

openAccelerometer satisfies typeof Contract.openAccelerometer;
openGyroscope satisfies typeof Contract.openGyroscope;
openAttitude satisfies typeof Contract.openAttitude;
orientations satisfies typeof Contract.orientations;
pedometerSteps satisfies typeof Contract.pedometerSteps;
