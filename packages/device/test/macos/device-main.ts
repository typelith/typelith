import { keepAwake, PlatformError, status as powerStatus, watch as watchPower } from "@lapisui/device/power";
import { status as networkStatus, watch as watchNetwork, watchDefault } from "@lapisui/device/network";
import { argv, pid } from "lith:process";
import { dlopen } from "lith:ffi";
import { count, item, lookup, owned, text, cfString, dictionary, setString, flag, integer, set, setList, yes, copyData, withData, pointer } from "@lapisui/capability-types/cf";
import { changes } from "./changes.js";

const { functions: io } = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", {
  IOPMCopyAssertionsByProcess: { arguments: ["pointer"], return: "int32" },
});
const { functions: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
  CFNumberCreate: { arguments: ["pointer", "int64", "pointer"], return: "pointer" },
});

function check(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

function coreFoundation(): void {
  using dict = owned(dictionary(), "dictionary");
  using key = cfString("key");
  check(text(dict.value, "key") === null, "absent field");
  const message = "\uFEFFone\0two🙂";
  setString(dict.value, key.value, message);
  const result = text(dict.value, "key");
  check(result === message, "CFString round trip " + JSON.stringify(result));
  set(dict.value, key.value, yes);
  check(flag(dict.value, "key") === true, "exported boolean");
  let refused = false;
  try { integer(dict.value, "key"); }
  catch (error) { refused = error instanceof PlatformError && error.code === "INTERNAL"; }
  check(refused, "wrong field type");
  using number = owned(cf.CFNumberCreate(0n, 3, new Int32Array([-7])), "CFNumberCreate");
  set(dict.value, key.value, number.value);
  check(integer(dict.value, "key") === -7, "signed field");
  setList(dict.value, key.value, number.value);
  const list = lookup(dict.value, key.value);
  check(count(list) === 1 && item(list, 0) === number.value, "single item list");

  // The dictionary keeps the data alive so the wipe can be checked after the callback.
  const bytes = new Uint8Array([5, 0, 9]);
  const copy = withData(bytes, data => {
    set(dict.value, key.value, data);
    return copyData(data);
  });
  check(copy.join() === "5,0,9" && bytes.join() === "5,0,9", "independent data");
  check(copyData(lookup(dict.value, key.value)).join() === "0,0,0", "data wiped");
  let failed = false;
  try {
    withData(bytes, data => {
      set(dict.value, key.value, data);
      throw new Error("stop");
    });
  } catch (error) { failed = error instanceof Error && error.message === "stop"; }
  check(failed && copyData(lookup(dict.value, key.value)).join() === "0,0,0", "data wiped on error");
  check(withData(new Uint8Array(0), copyData).length === 0, "empty data");
}

function assertions(): number {
  const out = new Uint8Array(8);
  check(io.IOPMCopyAssertionsByProcess(out) === 0, "IOPMCopyAssertionsByProcess failed");
  using table = owned(pointer(out), "IOPMCopyAssertionsByProcess");
  using key = owned(cf.CFNumberCreate(0n, 9, new Int32Array([pid])), "CFNumberCreate"); // kCFNumberIntType
  const mine = lookup(table.value, key.value);
  if (mine === 0n) return 0;
  let held = 0;
  for (let i = 0; i < count(mine); i++) {
    const entry = item(mine, i);
    if (text(entry, "AssertType") === "PreventUserIdleDisplaySleep" && text(entry, "AssertName") === "device-probe") held++;
  }
  return held;
}

async function wake(): Promise<void> {
  const aborted = new AbortController();
  aborted.abort();
  let refused = false;
  try { await keepAwake({ signal: aborted.signal }); }
  catch (error) { refused = error instanceof PlatformError && error.code === "USER_CANCELLED"; }
  check(refused && assertions() === 0, "pre-aborted request");
  const caller = new AbortController();
  await using lock = await keepAwake();
  check(assertions() === 1, "missing display assertion");
  await using second = await keepAwake({ signal: caller.signal });
  check(assertions() === 2, "missing second display assertion");
  await lock.close();
  await lock.close();
  check(await lock.released === "closed" && assertions() === 1, "close should release exactly one assertion");
  caller.abort();
  check(await second.released === "closed" && assertions() === 0, "abort should release the last assertion");
  await second.close();
  console.log("display assertions released");
}

async function snapshots(): Promise<void> {
  await using power = watchPower();
  await using network = watchNetwork();
  await using names = watchDefault();
  const states = power[Symbol.asyncIterator]();
  const paths = network[Symbol.asyncIterator]();
  const primary = names[Symbol.asyncIterator]();
  const first = await states.next();
  const now = await powerStatus();
  if (first.done) throw new Error("no power reading");
  check(first.value.thermal === now.thermal && first.value.charging === now.charging && first.value.batteryLevel === now.batteryLevel, "power mismatch");
  check(["nominal", "fair", "serious", "critical"].includes(now.thermal), "missing thermal state");
  check(now.batteryLevel === null ? now.charging === null : now.batteryLevel >= 0 && now.batteryLevel <= 1 && typeof now.charging === "boolean", "battery");
  const path = await paths.next();
  const name = await primary.next();
  const status = await networkStatus();
  if (path.done || name.done) throw new Error("no initial path");
  check(path.value.internet === status.internet && path.value.metered === status.metered, "path mismatch");
  check(["none", "limited", "unknown"].includes(status.internet) && typeof status.metered === "boolean", "path status");
  if (status.internet === "none") check(name.value === null, "default network while offline");
  else if (status.internet === "unknown") check(name.value !== null && name.value.length > 0, "no default interface");
  console.log("snapshots agree");
  for (const feed of [power, network, names]) {
    await feed.close();
    await feed.close();
  }
  check((await states.next()).done === true && (await paths.next()).done === true && (await primary.next()).done === true, "feed still open");
  await watchNetwork().close();
  console.log("feeds closed");
}

if (argv[2] === "changes") await changes();
else {
  coreFoundation();
  await snapshots();
  await wake();
}
