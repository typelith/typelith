import { ensurePermissions } from "@typelith/bindgen-android/resources";
// Android: @lapisui/sensors over the real JNI bridge (@typelith/bindgen-android).
//   orientations       WindowManager.getDefaultDisplay().getRotation() (0 permissions)
//   openAccelerometer  SensorManager TYPE_ACCELEROMETER (m/s², right-handed axes) via LapisSensors
//   openGyroscope      SensorManager TYPE_GYROSCOPE (rad/s) via LapisSensors
//   openAttitude       SensorManager TYPE_GAME_ROTATION_VECTOR (fallback TYPE_ROTATION_VECTOR, quaternion) via LapisSensors
//   pedometerSteps     SensorManager TYPE_STEP_COUNTER gated by ACTIVITY_RECOGNITION (never requested by IMU opens)
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { LapisHost, LapisSensors } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { latest } from "@lapisui/capability-types/feed";
import { orientationOf } from "./android-map.js";

const WINDOW_SERVICE = "window"; // Context.WINDOW_SERVICE
const POLL_MS = 200;
const TYPE_ACCELEROMETER = 1;
const TYPE_GYROSCOPE = 4;
const TYPE_GAME_ROTATION_VECTOR = 15;
const ACTIVITY_RECOGNITION = "android.permission.ACTIVITY_RECOGNITION";

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);

function bitsToF32(bits: bigint): number {
  f32View.setUint32(0, Number(bits & 0xffffffffn), true);
  return f32View.getFloat32(0, true);
}

function periodUsOf(hz: number | undefined): number {
  if (hz === undefined) return 20000; // ~50 Hz (SENSOR_DELAY_GAME)
  if (!Number.isFinite(hz) || hz <= 0) throw new PlatformError("UNSUPPORTED_OPTION", "hz must be a positive number");
  return Math.max(1000, Math.round(1_000_000 / hz));
}

class ImuVectorSensor implements Contract.HighFreqSensor<Contract.VectorSample> {
  #id: number;
  constructor(id: number) { this.#id = id; }
  readLatest(out: Contract.VectorSample): boolean {
    if (this.#id <= 0) return false;
    const snap = LapisSensors.readSnapshot(this.#id);
    if (snap === undefined || snap.length < 4) return false;
    out.timestampNs = snap[0]!;
    out.x = bitsToF32(snap[1]!);
    out.y = bitsToF32(snap[2]!);
    out.z = bitsToF32(snap[3]!);
    return true;
  }
  async close(): Promise<void> {
    if (this.#id <= 0) return;
    const id = this.#id;
    this.#id = 0;
    LapisSensors.closeImu(id);
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

class ImuAttitudeSensor implements Contract.HighFreqSensor<Contract.AttitudeSample> {
  #id: number;
  constructor(id: number) { this.#id = id; }
  readLatest(out: Contract.AttitudeSample): boolean {
    if (this.#id <= 0) return false;
    const snap = LapisSensors.readSnapshot(this.#id);
    if (snap === undefined || snap.length < 5) return false;
    out.timestampNs = snap[0]!;
    out.x = bitsToF32(snap[1]!);
    out.y = bitsToF32(snap[2]!);
    out.z = bitsToF32(snap[3]!);
    out.w = bitsToF32(snap[4]!);
    return true;
  }
  async close(): Promise<void> {
    if (this.#id <= 0) return;
    const id = this.#id;
    this.#id = 0;
    LapisSensors.closeImu(id);
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const openAccelerometer: typeof Contract.openAccelerometer = async options => {
  const id = LapisSensors.openImu(applicationContext(), TYPE_ACCELEROMETER, periodUsOf(options?.hz));
  if (id <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "no accelerometer sensor");
  return new ImuVectorSensor(id);
};

export const openGyroscope: typeof Contract.openGyroscope = async options => {
  const id = LapisSensors.openImu(applicationContext(), TYPE_GYROSCOPE, periodUsOf(options?.hz));
  if (id <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "no gyroscope sensor");
  return new ImuVectorSensor(id);
};

export const openAttitude: typeof Contract.openAttitude = async options => {
  const id = LapisSensors.openImu(applicationContext(), TYPE_GAME_ROTATION_VECTOR, periodUsOf(options?.hz));
  if (id <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "no attitude/rotation vector sensor");
  return new ImuAttitudeSensor(id);
};

function orientation(): Contract.Orientation | null {
  const wm = applicationContext().getSystemService(WINDOW_SERVICE);
  if (wm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    const display = wm.getDefaultDisplay();
    if (display === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    try {
      const rotation = display.getRotation();
      // the size is that of the turned screen: turned by a quarter, a portrait-natural device is wider than high
      return orientationOf(rotation, (display.getWidth() > display.getHeight()) !== (rotation % 2 === 1));
    } finally { void display.close(); }
  } finally {
    void wm.close();
  }
}

export const orientations: typeof Contract.orientations = () => latest<Contract.Orientation>(async (emit, signal) => {
  let last: Contract.Orientation | null = null;
  while (!signal.aborted) {
    const next = orientation();
    if (next !== null && next !== last) {
      last = next;
      emit(next);
    }
    if (signal.aborted) break;
    await new Promise<void>(resolve => {
      const onAbort = (): void => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, POLL_MS);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
});

export const pedometerSteps: typeof Contract.pedometerSteps = () => {
  const app = applicationContext();
  return latest<Contract.StepReading>(async (emit, signal) => {
    await ensurePermissions(app, (names, done) => LapisHost.requestRuntimePermissions(names, done), [ACTIVITY_RECOGNITION], "count steps");
    if (signal.aborted) return;
    const id = LapisSensors.openStepCounter(app, steps => {
      if (!signal.aborted) emit({ steps, basis: "since-boot" });
    });
    if (id <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "no hardware step counter sensor");
    try {
      await new Promise<void>(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      LapisSensors.closeStepCounter(id);
    }
  });
};
