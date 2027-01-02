import type * as Contract from "../../power/contract.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { observeNotifications } from "@lapisui/capability-types/objc";
import { dlopen, objc } from "lith:ffi";
import { cfString, count, flag, integer, item, owned, text } from "@lapisui/capability-types/cf";
import * as Device from "../../gen/macos.gen.js";
import { assertionError, snapshotOf, type Battery } from "./macos-map.js";

const POWER_SOURCE_NOTIFY = new TextEncoder().encode("com.apple.system.powersources\0"); // kIOPSNotifyAnyPowerSource
const QUEUE_LABEL = new TextEncoder().encode("device.power\0");

const { functions: io } = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", {
  IOPSCopyPowerSourcesInfo: { arguments: [], return: "pointer" },
  IOPSCopyPowerSourcesList: { arguments: ["pointer"], return: "pointer" },
  IOPSGetPowerSourceDescription: { arguments: ["pointer", "pointer"], return: "pointer" },
  IOPMAssertionCreateWithName: { arguments: ["pointer", "uint32", "pointer", "pointer"], return: "int32" },
  IOPMAssertionRelease: { arguments: ["uint32"], return: "int32" },
});

function battery(): Battery | null {
  using info = owned(io.IOPSCopyPowerSourcesInfo(), "IOPSCopyPowerSourcesInfo");
  using sources = owned(io.IOPSCopyPowerSourcesList(info.value), "IOPSCopyPowerSourcesList");
  const n = count(sources.value);
  for (let i = 0; i < n; i++) {
    const description = io.IOPSGetPowerSourceDescription(info.value, item(sources.value, i));
    if (description === 0n) throw new PlatformError("INTERNAL", "missing power source description");
    if (text(description, "Type") !== "InternalBattery" || flag(description, "Is Present") === false) continue;
    return {
      current: integer(description, "Current Capacity"),
      maximum: integer(description, "Max Capacity"),
      state: text(description, "Power Source State"),
    };
  }
  return null;
}

function read(info: Device.NSProcessInfo): Contract.PowerStatus {
  return snapshotOf(battery(), info.thermalState);
}

export async function status(): Promise<Contract.PowerStatus> {
  using info = Device.NSProcessInfo.processInfo;
  return read(info);
}
status satisfies typeof Contract.status;

export function watch(opts?: { signal?: AbortSignal }): Feed<Contract.PowerStatus> {
  let info: Device.NSProcessInfo | undefined;
  let observer: { close(): void } | undefined;
  let queue: objc.Instance<"NSObject"> | undefined;
  let token: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const feed = latestFeed<Contract.PowerStatus>(async () => {
    if (timer !== undefined) clearInterval(timer);
    const process = info;
    info = undefined;
    try {
      observer?.close();
      if (token !== undefined) Device.notify_cancel(token);
    } finally {
      queue?.close();
      process?.close();
    }
  }, { signal: opts?.signal });
  if (feed.closed) return feed;
  let last: Contract.PowerStatus | undefined;
  function refresh(): void {
    if (info === undefined) return;
    try {
      const next = read(info);
      if (last?.batteryLevel === next.batteryLevel && last.charging === next.charging && last.thermal === next.thermal) return;
      last = next;
      feed.push(next);
    } catch (error) {
      feed.fail(error);
    }
  }
  try {
    info = Device.NSProcessInfo.processInfo;
    observer = observeNotifications([
      objc.constant("NSProcessInfoThermalStateDidChangeNotification", "NSString"),
      objc.constant("NSProcessInfoPowerStateDidChangeNotification", "NSString"),
    ], refresh);
    queue = Device.dispatch_queue_create(QUEUE_LABEL, null);
    const outToken = new Int32Array(1);
    const status = Device.notify_register_dispatch(POWER_SOURCE_NOTIFY, new Uint8Array(outToken.buffer), queue, () => { refresh(); });
    if (status === 0) token = outToken[0]!;
    else {
      queue.close();
      queue = undefined;
      timer = setInterval(refresh, 30000);
    }
    refresh();
  } catch (error) {
    feed.fail(error);
  }
  return feed;
}
watch satisfies typeof Contract.watch;

function assertDisplay(name: string): number {
  using kind = cfString("PreventUserIdleDisplaySleep");
  using reason = cfString(name);
  const id = new Uint32Array(1);
  const result = io.IOPMAssertionCreateWithName(kind.value, 255, reason.value, id); // kIOPMAssertionLevelOn
  if (result !== 0) throw new PlatformError(assertionError(result), "IOPMAssertionCreateWithName failed with " + result);
  return id[0]!;
}

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  const signal = opts?.signal;
  if (signal?.aborted) throw new PlatformError("USER_CANCELLED", signal.reason);
  using info = Device.NSProcessInfo.processInfo;
  const id = assertDisplay(info.processName);
  const { promise: released, resolve } = Promise.withResolvers<"closed" | "lost">();
  let closing: Promise<void> | undefined;
  async function release(): Promise<void> {
    signal?.removeEventListener("abort", cancel);
    const result = io.IOPMAssertionRelease(id);
    if (result !== 0) {
      resolve("lost");
      throw new PlatformError(assertionError(result), "IOPMAssertionRelease failed with " + result);
    }
    resolve("closed");
  }
  function close(): Promise<void> { return closing ??= release(); }
  function cancel(): void { void close().catch(() => {}); }
  signal?.addEventListener("abort", cancel, { once: true });
  return { released, close, [Symbol.asyncDispose]: close };
}
keepAwake satisfies typeof Contract.keepAwake;
