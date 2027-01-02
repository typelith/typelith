// Built by ../linux.test.mjs with `lith build` and run against the system bus (the real one, or a private one with a real
// iio-sensor-proxy over a mocked accelerometer): the typed errors of what Linux cannot give, and watchOrientation().
import { PlatformError, openAccelerometer, openAttitude, openGyroscope, watchOrientation, watchSteps } from "@lapisui/sensors";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "ok";
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

async function main(): Promise<void> {
  console.log("accelerometer", await code(() => openAccelerometer()));
  console.log("gyroscope", await code(() => openGyroscope({ hz: 50 })));
  console.log("attitude", await code(() => openAttitude()));
  const steps = watchSteps();
  console.log("pedometer", await code(() => steps[Symbol.asyncIterator]().next()));
  await steps.close();
  const feed = watchOrientation();
  const it = feed[Symbol.asyncIterator]();
  try {
    const first = await it.next();
    console.log("orientation", first.done === true ? "done" : first.value);
    const other = watchOrientation();
    console.log("other", (await other[Symbol.asyncIterator]().next()).value);
    await other.close(); // must not end the first feed
    console.log("ready");
    const second = await Promise.race([it.next(), new Promise<string>(resolve => setTimeout(() => resolve("timeout"), 20000))]);
    console.log("orientation", typeof second === "string" ? second : second.done === true ? "done" : second.value);
  } catch (e) {
    console.log("orientation", e instanceof PlatformError ? e.code : String(e));
  }
  await feed.close();
}

await main();
