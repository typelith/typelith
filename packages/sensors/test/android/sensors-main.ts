// The e2e program of test/android.test.mjs for @lapisui/sensors:
// real SensorManager accelerometer, gyroscope, attitude quaternion, pedometer permission/hardware check, and watchOrientation().
import { openAccelerometer, openAttitude, openGyroscope, watchOrientation, watchSteps } from "@lapisui/sensors";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function pollSample<T>(read: (out: T) => boolean, out: T, pred: (s: T) => boolean): Promise<T> {
  for (let i = 0; i < 120; i++) {
    if (read(out) && pred(out)) return out;
    await new Promise<void>(r => setTimeout(r, 50));
  }
  throw new Error("timed out waiting for sensor sample");
}

async function main(): Promise<void> {
  // 1. The pedometer asks for ACTIVITY_RECOGNITION; the emulator may have no step counter behind it
  const steps = watchSteps();
  const first = code(() => steps[Symbol.asyncIterator]().next());
  logLine("pedometer " + await Promise.race([first, new Promise<string>(r => setTimeout(() => r("waiting for a step"), 20000))]));
  await steps.close();

  // 2. Real accelerometer driven by `adb emu sensor set acceleration 1.5:2.5:9.5`
  const accel = await openAccelerometer({ hz: 50 });
  logLine("ready_accel");
  const accOut = { timestampNs: 0n, x: 0, y: 0, z: 0 };
  await pollSample(o => accel.readLatest(o), accOut, o => o.timestampNs > 0n && Math.abs(o.x - 1.5) < 0.25 && Math.abs(o.y - 2.5) < 0.25 && Math.abs(o.z - 9.5) < 0.25);
  logLine("accel " + JSON.stringify({ ts: accOut.timestampNs > 0n, x: accOut.x, y: accOut.y, z: accOut.z }));
  await accel.close();

  // 3. Real gyroscope driven by `adb emu sensor set gyroscope 0.25:-0.5:0.75`
  const gyro = await openGyroscope({ hz: 50 });
  logLine("ready_gyro");
  const gyroOut = { timestampNs: 0n, x: 0, y: 0, z: 0 };
  await pollSample(o => gyro.readLatest(o), gyroOut, o => o.timestampNs > 0n && Math.abs(o.x - 0.25) < 0.15 && Math.abs(o.y + 0.5) < 0.15 && Math.abs(o.z - 0.75) < 0.15);
  logLine("gyro " + JSON.stringify({ ts: gyroOut.timestampNs > 0n, x: gyroOut.x, y: gyroOut.y, z: gyroOut.z }));
  await gyro.close();

  // 4. Real attitude quaternion (TYPE_GAME_ROTATION_VECTOR / TYPE_ROTATION_VECTOR)
  const att = await openAttitude({ hz: 50 });
  const attOut = { timestampNs: 0n, x: 0, y: 0, z: 0, w: 0 };
  await pollSample(o => att.readLatest(o), attOut, o => o.timestampNs > 0n);
  const norm = Math.sqrt(attOut.x * attOut.x + attOut.y * attOut.y + attOut.z * attOut.z + attOut.w * attOut.w);
  logLine("attitude " + JSON.stringify({ ts: attOut.timestampNs > 0n, norm }));
  await att.close();

  // 5. Display rotation feed
  for await (const o of watchOrientation()) logLine("orientation " + o);
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
