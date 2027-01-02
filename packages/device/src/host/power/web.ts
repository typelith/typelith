import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

interface Battery extends EventTarget { level: number; charging: boolean }
type BatteryNavigator = Navigator & { getBattery?(): Promise<Battery> };

async function battery() {
  const nav: BatteryNavigator | undefined = globalThis.navigator;
  if (!nav?.getBattery) throw new PlatformError("UNSUPPORTED_OS");
  try {
    return await nav.getBattery();
  } catch (error) {
    throw new PlatformError("PERMISSION_DENIED", error);
  }
}

function snapshot(b: Battery): Contract.PowerStatus {
  return { batteryLevel: b.level, charging: b.charging, thermal: "unknown" };
}

export async function status() {
  return snapshot(await battery());
}
status satisfies typeof Contract.status;

export function watch(opts?: { signal?: AbortSignal }) {
  return latest<Contract.PowerStatus>(async (emit, signal) => {
    const b = await battery();
    if (signal.aborted) return;
    const update = () => emit(snapshot(b));
    b.addEventListener("levelchange", update, { signal });
    b.addEventListener("chargingchange", update, { signal });
    update();
  }, opts?.signal);
}
watch satisfies typeof Contract.watch;

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  const signal = opts?.signal;
  signal?.throwIfAborted();
  if (!globalThis.navigator?.wakeLock) throw new PlatformError("UNSUPPORTED_OS");
  let lock: WakeLockSentinel;
  try {
    lock = await navigator.wakeLock.request("screen");
  } catch (error) {
    throw new PlatformError("PERMISSION_DENIED", error);
  }
  const { promise: released, resolve } = Promise.withResolvers<"closed" | "revoked" | "lost">();
  let closing: Promise<void> | undefined;
  function finish(reason: "closed" | "revoked" | "lost") {
    signal?.removeEventListener("abort", cancel);
    lock.removeEventListener("release", revoked);
    resolve(reason);
  }
  function revoked() { finish("revoked"); }
  async function release() {
    lock.removeEventListener("release", revoked);
    try {
      await lock.release();
      finish("closed");
    } catch (error) {
      finish("lost");
      throw new PlatformError("INTERNAL", error);
    }
  }
  function close() { return closing ??= lock.released ? Promise.resolve() : release(); }
  function cancel() { void close().catch(() => {}); }
  if (lock.released) revoked();
  else {
    lock.addEventListener("release", revoked);
    signal?.addEventListener("abort", cancel, { once: true });
  }
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  return { released, close, [Symbol.asyncDispose]: close };
}
keepAwake satisfies typeof Contract.keepAwake;
