// Android: @lapisui/sensors over `jni` of `lith:ffi` (no handwritten Java).
//   watchOrientation   WindowManager.getDefaultDisplay().getRotation() (0 permissions)
//   openAccelerometer  SensorManager TYPE_ACCELEROMETER (m/s², right-handed axes) via SensorEventListener.implement
//   openGyroscope      SensorManager TYPE_GYROSCOPE (rad/s) via SensorEventListener.implement
//   openAttitude       SensorManager TYPE_GAME_ROTATION_VECTOR (fallback TYPE_ROTATION_VECTOR, quaternion) via SensorEventListener.implement
//   watchSteps         SensorManager TYPE_STEP_COUNTER gated by ACTIVITY_RECOGNITION (never requested by IMU opens)
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { ensurePermissions, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { Handler, HandlerThread, Sensor, SensorEventListener, SensorManager, WindowManager } from "../gen/android.gen.js";
import { orientationOf } from "./android-map.js";

const WINDOW_SERVICE = "window"; // Context.WINDOW_SERVICE
const SENSOR_SERVICE = "sensor"; // Context.SENSOR_SERVICE
const POLL_MS = 200;
const ACTIVITY_RECOGNITION = "android.permission.ACTIVITY_RECOGNITION";

function periodUsOf(hz: number | undefined): number {
  if (hz === undefined) return 20000; // ~50 Hz (SENSOR_DELAY_GAME)
  if (!Number.isFinite(hz) || hz <= 0) throw new PlatformError("UNSUPPORTED_OPTION", "hz must be a positive number");
  return Math.max(1000, Math.round(1_000_000 / hz));
}

// Dedicated daemon HandlerThread so sensor callbacks never block Android's UI thread while JS reads the event.
let sharedHandler: Promise<Handler> | undefined;
function sensorHandler(): Promise<Handler> {
  if (sharedHandler !== undefined) return sharedHandler;
  const creating = (async () => {
    using thread = HandlerThread.create("LapisSensors");
    thread.setDaemon(true);
    thread.start();
    using looper = await thread.getLooper();
    if (looper === null) throw new PlatformError("INTERNAL", "HandlerThread has no Looper");
    return Handler.create(looper);
  })();
  sharedHandler = creating;
  creating.catch(() => { if (sharedHandler === creating) sharedHandler = undefined; });
  return creating;
}

interface SampleState {
  has: boolean; closed: boolean;
  timestampNs: bigint; x: number; y: number; z: number; w: number;
}

class ImuSensor<T extends Contract.VectorSample> implements Contract.HighFreqSensor<T> {
  readonly #sm: SensorManager;
  readonly #listener: jni.Implementation<"android.hardware.SensorEventListener">;
  readonly #state: SampleState;
  readonly #attitude: boolean;

  constructor(sm: SensorManager, listener: jni.Implementation<"android.hardware.SensorEventListener">, state: SampleState, attitude: boolean) {
    this.#sm = sm;
    this.#listener = listener;
    this.#state = state;
    this.#attitude = attitude;
  }

  readLatest(out: T): boolean {
    const s = this.#state;
    if (s.closed || !s.has) return false;
    out.timestampNs = s.timestampNs;
    out.x = s.x;
    out.y = s.y;
    out.z = s.z;
    if (this.#attitude) (out as unknown as Contract.AttitudeSample).w = s.w;
    return true;
  }

  async close(): Promise<void> {
    if (this.#state.closed) return;
    this.#state.closed = true;
    try { await this.#sm.unregisterListener(this.#listener); }
    finally { this.#listener.close(); this.#sm.close(); }
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

async function openImu<T extends Contract.VectorSample>(sensorType: number, hz: number | undefined, missing: string, attitude: boolean): Promise<ImuSensor<T>> {
  const periodUs = periodUsOf(hz);
  using raw = systemService(SENSOR_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE", missing);
  const sm = new SensorManager(raw.as("android.hardware.SensorManager"));
  let listener: jni.Implementation<"android.hardware.SensorEventListener"> | undefined;
  try {
    let sensor = sm.getDefaultSensor(sensorType);
    if (sensor === null && sensorType === Sensor.TYPE_GAME_ROTATION_VECTOR) sensor = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
    if (sensor === null) throw new PlatformError("HARDWARE_UNAVAILABLE", missing);
    using _sensor = sensor;
    const computeW = sensor.getType() === Sensor.TYPE_GAME_ROTATION_VECTOR || sensor.getType() === Sensor.TYPE_ROTATION_VECTOR;
    const state: SampleState = { has: false, closed: false, timestampNs: 0n, x: 0, y: 0, z: 0, w: 0 };
    // Non-zero timeout keeps the HandlerThread from reusing SensorEvent before JS reads timestamp/values.
    listener = SensorEventListener.implement({
      onSensorChanged(event) {
        if (event === null) return;
        using _ = event;
        if (state.closed) return;
        const v = event.values;
        if (v === null || v.length < 3) return;
        const x = v[0]!, y = v[1]!, z = v[2]!;
        let w = 0;
        if (computeW) {
          if (v.length >= 4 && v[3]! !== 0) w = v[3]!;
          else { const sq = 1 - (x * x + y * y + z * z); w = sq > 0 ? Math.sqrt(sq) : 0; }
        }
        state.timestampNs = event.timestamp;
        state.x = x; state.y = y; state.z = z; state.w = w; state.has = true;
      },
      onAccuracyChanged(s) { s?.close(); },
    });
    const handler = await sensorHandler();
    if (!(await sm.registerListener(listener, sensor, periodUs > 0 ? periodUs : SensorManager.SENSOR_DELAY_GAME, handler))) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", missing);
    }
    return new ImuSensor<T>(sm, listener, state, attitude);
  } catch (e) {
    listener?.close();
    sm.close();
    throw javaError(e);
  }
}

export const openAccelerometer: typeof Contract.openAccelerometer = options =>
  openImu(Sensor.TYPE_ACCELEROMETER, options?.hz, "no accelerometer sensor", false);

export const openGyroscope: typeof Contract.openGyroscope = options =>
  openImu(Sensor.TYPE_GYROSCOPE, options?.hz, "no gyroscope sensor", false);

export const openAttitude: typeof Contract.openAttitude = options =>
  openImu(Sensor.TYPE_GAME_ROTATION_VECTOR, options?.hz, "no attitude/rotation vector sensor", true);

function orientation(): Contract.Orientation | null {
  try {
    using raw = systemService(WINDOW_SERVICE);
    if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using wm = new WindowManager(raw.as("android.view.WindowManager"));
    using display = wm.getDefaultDisplay();
    if (display === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const rotation = display.getRotation();
    // the size is that of the turned screen: turned by a quarter, a portrait-natural device is wider than high
    return orientationOf(rotation, (display.getWidth() > display.getHeight()) !== (rotation % 2 === 1));
  } catch (e) { throw javaError(e); }
}

export const watchOrientation: typeof Contract.watchOrientation = opts => latest<Contract.Orientation>(async (emit, signal) => {
  let last: Contract.Orientation | null = null;
  while (!signal.aborted) {
    const next = orientation();
    if (next !== null && next !== last) { last = next; emit(next); }
    if (signal.aborted) break;
    await new Promise<void>(resolve => {
      const onAbort = (): void => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, POLL_MS);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}, opts?.signal);

export const watchSteps: typeof Contract.watchSteps = opts => latest<Contract.StepReading>(async (emit, signal) => {
  await ensurePermissions([ACTIVITY_RECOGNITION], "count steps");
  if (signal.aborted) return;
  try {
    using raw = systemService(SENSOR_SERVICE);
    if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "no hardware step counter sensor");
    using sm = new SensorManager(raw.as("android.hardware.SensorManager"));
    using sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
    if (sensor === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "no hardware step counter sensor");
    let closed = false;
    using listener = SensorEventListener.implement({
      onSensorChanged(event) {
        if (event === null) return;
        using _ = event;
        if (closed || signal.aborted) return;
        const v = event.values;
        if (v !== null && v.length >= 1) emit({ steps: v[0]!, basis: "since-boot" });
      },
      onAccuracyChanged(s) { s?.close(); },
    }).ref();
    const handler = await sensorHandler();
    if (!(await sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, handler))) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", "no hardware step counter sensor");
    }
    try {
      await aborted(signal);
    } finally {
      closed = true;
      await sm.unregisterListener(listener);
    }
  } catch (e) { throw javaError(e); }
}, opts?.signal);
