// Built by ../linux-power.test.mjs with `lith build` (target linux) and run against the host's real UPower and
// power-profiles-daemon on the system bus: one powerStatus() snapshot, the first watchPower() snapshot and a clean
// close, then keepAwake() through the XDG Inhibit portal of the test's private session bus.
import { keepAwake, powerStatus, watchPower } from "@lapisui/device/power";

const show = (s: { batteryLevel: number | null; charging: boolean | null; thermal: string }) =>
  `${s.batteryLevel === null ? "null" : s.batteryLevel.toFixed(2)} ${String(s.charging)} ${s.thermal}`;

async function main(): Promise<void> {
  console.log("status", show(await powerStatus()));
  const feed = watchPower();
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  console.log("watch", first.done === true ? "done" : show(first.value));
  await feed.close();
  console.log("closed", (await it.next()).done === true);
  try {
    const lock = await keepAwake();
    console.log("keepAwake held");
    await lock.close();
    console.log("keepAwake released", await lock.released);
  } catch (e) {
    console.log("keepAwake", e instanceof Error ? e.message : String(e));
  }
}

await main();
