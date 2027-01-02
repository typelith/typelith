// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// queries power status / watch / keepAwake and network status / watch.
import { status as powerStatus, watch as watchPower, keepAwake } from "@lapisui/device/power";
import { status as networkStatus, watch as watchNetwork } from "@lapisui/device/network";
import { argv } from "lith:process";

const [cmd, holdMs] = argv.slice(2);
if (cmd === "status") {
  const p = await powerStatus();
  const n = await networkStatus();
  console.log("power " + JSON.stringify(p));
  console.log("network " + JSON.stringify(n));
  const pf = watchPower();
  const pit = pf[Symbol.asyncIterator]();
  const p0 = await pit.next();
  console.log("watch-power " + JSON.stringify(p0.value));
  await pf.close();
  const nf = watchNetwork();
  const nit = nf[Symbol.asyncIterator]();
  const n0 = await nit.next();
  console.log("watch-network " + JSON.stringify(n0.value));
  await nf.close();
} else if (cmd === "wake") {
  const lock = await keepAwake();
  console.log("awake");
  await new Promise<void>(resolve => setTimeout(() => resolve(), Number(holdMs ?? "2500")));
  await lock.close();
  console.log("released " + (await lock.released));
}
