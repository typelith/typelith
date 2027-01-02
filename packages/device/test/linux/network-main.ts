// Built by ../linux.test.mjs with `lith build` (target linux) and run against the host's NetworkManager on the system
// bus: one status() snapshot, then the first watch() snapshot and a clean close.
import { status, watch, watchDefault } from "@lapisui/device/network";

async function main(): Promise<void> {
  const now = await status();
  console.log("status", now.internet, String(now.metered));
  const feed = watch();
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  console.log("watch", first.done === true ? "done" : first.value.internet + " " + String(first.value.metered));
  await feed.close();
  const after = await it.next();
  console.log("closed", after.done === true);
  const names = watchDefault();
  const name = await names[Symbol.asyncIterator]().next();
  console.log("default", name.done === true ? "done" : String(name.value));
  await names.close();
}

await main();
