// Windows (@lapisui/device/power): Win32 GetSystemPowerStatus + PowerCreateRequest / PowerSetRequest / PowerClearRequest
// (../../gen/windows.gen.ts from Windows.Win32.winmd) paired with WinRT Windows.System.Power.PowerManager change events
// (../../gen/windows-power.gen.ts from Windows.System.winmd).
// - thermal: Windows user-mode APIs do not expose a standardized thermal level, reported honestly as "unknown".
// - keepAwake: acquires a handle-scoped PowerRequestDisplayRequired + PowerRequestSystemRequired power request.
import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { winrtTransport } from "@typelith/bindgen-windows";
import { NativeBlock, lastError, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  CloseHandle, GetSystemPowerStatus, POWER_REQUEST_TYPE, PowerClearRequest, PowerCreateRequest, PowerSetRequest,
  REASON_CONTEXT, SYSTEM_POWER_STATUS,
} from "../../gen/windows.gen.js";
import * as TABLE from "../../gen/windows-power.winrt.gen.js";
import { PowerManager, installTransport } from "../../gen/windows-power.gen.js";
import { latest } from "@lapisui/capability-types/feed";

installTransport(winrtTransport(TABLE));

const POWER_REQUEST_CONTEXT_VERSION = 0;
const POWER_REQUEST_CONTEXT_SIMPLE_STRING = 1;
const INVALID_HANDLE_VALUE = (1n << 64n) - 1n;

function readPower(): Contract.PowerStatus {
  const buf = new Uint8Array(SYSTEM_POWER_STATUS.size);
  if (GetSystemPowerStatus(buf) === 0) {
    throw new PlatformError("INTERNAL", new Error("GetSystemPowerStatus failed: error " + String(lastError())));
  }
  const ac = buf[SYSTEM_POWER_STATUS.fields.ACLineStatus.offset]!;
  const flag = buf[SYSTEM_POWER_STATUS.fields.BatteryFlag.offset]!;
  const percent = buf[SYSTEM_POWER_STATUS.fields.BatteryLifePercent.offset]!;
  // BatteryFlag 128 (0x80) = no system battery; 255 = unknown.
  const noBattery = flag === 128;
  const batteryLevel = !noBattery && percent <= 100 ? percent / 100 : null;
  const charging = noBattery ? null : (flag !== 255 && (flag & 8) !== 0) ? true : ac === 1 ? true : ac === 0 ? false : null;
  return { batteryLevel, charging, thermal: "unknown" };
}

export async function powerStatus(): Promise<Contract.PowerStatus> {
  return readPower();
}
powerStatus satisfies typeof Contract.powerStatus;

export function watchPower() {
  return latest<Contract.PowerStatus>(async (emit, signal) => {
    const push = (): void => { if (!signal.aborted) emit(readPower()); };
    const tBattery = PowerManager.onBatteryStatusChanged(push);
    const tCharge = PowerManager.onRemainingChargePercentChanged(push);
    const tSupply = PowerManager.onPowerSupplyStatusChanged(push);
    try {
      emit(readPower());
      if (!signal.aborted) {
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
    } finally {
      PowerManager.offBatteryStatusChanged(tBattery);
      PowerManager.offRemainingChargePercentChanged(tCharge);
      PowerManager.offPowerSupplyStatusChanged(tSupply);
    }
  });
}
watchPower satisfies typeof Contract.watchPower;

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  if (opts?.signal?.aborted) {
    throw new PlatformError("USER_CANCELLED", new Error("keepAwake aborted before acquisition"));
  }
  const reason = NativeBlock.of(wide("lapis keepAwake"));
  const ctx = new Uint8Array(REASON_CONTEXT.size);
  writeU32(ctx, REASON_CONTEXT.fields.Version.offset, POWER_REQUEST_CONTEXT_VERSION);
  writeU32(ctx, REASON_CONTEXT.fields.Flags.offset, POWER_REQUEST_CONTEXT_SIMPLE_STRING);
  writePointer(ctx, REASON_CONTEXT.fields.Reason.offset, reason.address);
  let handle = 0n;
  try {
    handle = PowerCreateRequest(ctx);
  } finally {
    reason.free();
  }
  if (handle === 0n || handle === INVALID_HANDLE_VALUE) {
    throw new PlatformError("INTERNAL", new Error("PowerCreateRequest failed: error " + String(lastError())));
  }
  if (PowerSetRequest(handle, POWER_REQUEST_TYPE.PowerRequestDisplayRequired) === 0
    || PowerSetRequest(handle, POWER_REQUEST_TYPE.PowerRequestSystemRequired) === 0) {
    const err = lastError();
    PowerClearRequest(handle, POWER_REQUEST_TYPE.PowerRequestDisplayRequired);
    PowerClearRequest(handle, POWER_REQUEST_TYPE.PowerRequestSystemRequired);
    CloseHandle(handle);
    throw new PlatformError("INTERNAL", new Error("PowerSetRequest failed: error " + String(err)));
  }

  let closed = false;
  const released = Promise.withResolvers<"closed" | "revoked" | "lost">();
  const release = (): void => {
    if (closed) return;
    closed = true;
    PowerClearRequest(handle, POWER_REQUEST_TYPE.PowerRequestDisplayRequired);
    PowerClearRequest(handle, POWER_REQUEST_TYPE.PowerRequestSystemRequired);
    CloseHandle(handle);
    released.resolve("closed");
  };
  const onAbort = (): void => { release(); };
  opts?.signal?.addEventListener("abort", onAbort, { once: true });

  const close = async (): Promise<void> => {
    opts?.signal?.removeEventListener("abort", onAbort);
    release();
  };
  return { released: released.promise, close, [Symbol.asyncDispose]: close };
}
keepAwake satisfies typeof Contract.keepAwake;
