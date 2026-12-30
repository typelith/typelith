// The e2e program of test/android.test.mjs: drives @lapisui/device/power on a real Android device and reports through android.util.Log
// (tag LithE2E: the program's stdout does not reach an Android shell, logcat does). The test compares each line with `dumpsys`.
//   power {…}   powerStatus() once
//   watching    watchPower() is open; "watch {…}" is every snapshot it delivers (the first is the sticky broadcast)
//   awake held  keepAwake() took effect (the test reads `dumpsys window`); it is released when a snapshot with level 13 % arrives
//   awake released closed / done
import { powerStatus, watchPower, keepAwake } from "@lapisui/device/power";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  logLine("power " + JSON.stringify(await powerStatus()));
  const feed = watchPower();
  logLine("watching");
  let lock: Awaited<ReturnType<typeof keepAwake>> | undefined;
  for await (const s of feed) {
    logLine("watch " + JSON.stringify(s));
    if (lock === undefined) {
      lock = await keepAwake();
      logLine("awake held");
    } else if (s.batteryLevel === 0.13) {
      await lock.close();
      logLine("awake released " + await lock.released);
      break;
    }
  }
  await feed.close();
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
