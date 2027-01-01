import type * as Contract from "../../power/contract.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { swiftTransport } from "@typelith/bindgen-darwin";
import { dlopen } from "lith:ffi";
import * as Foundation from "../../gen/macos-Foundation.gen.js";
import * as Power from "../../gen/macos-DevicePower.gen.js";
import { cfString, count, flag, integer, item, owned, text } from "@typelith/bindgen-darwin/cf";
import { assertionError, snapshotOf, type Battery } from "./macos-map.js";

Foundation.installTransport(swiftTransport("Foundation"));
Power.installTransport(swiftTransport("DevicePower"));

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

function read(info: Foundation.ProcessInfo): Contract.PowerStatus {
  return snapshotOf(battery(), info.thermalState().kind);
}

export async function powerStatus(): Promise<Contract.PowerStatus> {
  await using info = Foundation.ProcessInfo.processInfo();
  return read(info);
}
powerStatus satisfies typeof Contract.powerStatus;

export function watchPower(): Feed<Contract.PowerStatus> {
  let info: Foundation.ProcessInfo | undefined;
  let updates: Power.PowerUpdates | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const feed = latestFeed<Contract.PowerStatus>(async () => {
    if (timer !== undefined) clearInterval(timer);
    const process = info;
    info = undefined;
    try { await updates?.close(); } finally { await process?.close(); }
  });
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
    info = Foundation.ProcessInfo.processInfo();
    updates = Power.PowerUpdates.init(refresh);
    if (!updates.watchesSources()) timer = setInterval(refresh, 30000);
    refresh();
  } catch (error) {
    feed.fail(error);
  }
  return feed;
}
watchPower satisfies typeof Contract.watchPower;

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
  await using info = Foundation.ProcessInfo.processInfo();
  const id = assertDisplay(info.processName());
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
