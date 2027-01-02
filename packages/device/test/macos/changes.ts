// Run LITH_DEVICE_CHANGES=1 node tools/gates.mjs --files packages/device/test/macos.test.mjs on a laptop, change power, go offline and join Wi-Fi with another gateway.
import { watch as watchPower } from "@lapisui/device/power";
import { watchDefault, watch as watchNetwork } from "@lapisui/device/network";

export async function changes(): Promise<void> {
  await using power = watchPower();
  await using names = watchDefault();
  await using network = watchNetwork();
  const states = power[Symbol.asyncIterator]();
  const paths = names[Symbol.asyncIterator]();
  const status = network[Symbol.asyncIterator]();
  const first = await states.next();
  const start = await paths.next();
  const initial = await status.next();
  if (first.done || first.value.charging === null || start.done || start.value === null || initial.done || initial.value.internet !== "unknown") {
    throw new Error("needs a battery and a connected network");
  }
  console.error("Change the power source");
  for (;;) {
    const next = await states.next();
    if (next.done || next.value.charging === null) throw new Error("lost battery");
    if (next.value.charging !== first.value.charging) break;
  }
  console.error("Disconnect from all networks");
  for (;;) {
    const next = await status.next();
    if (next.done) throw new Error("lost network status");
    if (next.value.internet === "none") break;
  }
  console.error("Join a network with another gateway");
  for (;;) {
    const next = await status.next();
    if (next.done) throw new Error("lost network status");
    if (next.value.internet === "unknown") break;
  }
  for (;;) {
    const next = await paths.next();
    if (next.done) throw new Error("lost path monitor");
    if (next.value !== null && next.value !== start.value) break;
  }
  console.log("changes observed");
}
