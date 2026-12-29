// Built by ../linux-power.test.mjs and run against a real upowerd over a mocked battery (private system bus): the first
// watchPower() snapshot, then the next one after the test changes the battery under it.
import { watchPower } from "@lapisui/device/power";

const show = (s: { batteryLevel: number | null; charging: boolean | null; thermal: string }) =>
  `${s.batteryLevel === null ? "null" : s.batteryLevel.toFixed(2)} ${String(s.charging)} ${s.thermal}`;

async function main(): Promise<void> {
  const feed = watchPower();
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  console.log("first", first.done === true ? "done" : show(first.value));
  const second = await Promise.race([it.next(), new Promise<string>(resolve => setTimeout(() => resolve("timeout"), 40000))]);
  console.log("second", typeof second === "string" ? second : second.done === true ? "done" : show(second.value));
  await feed.close();
}

await main();
