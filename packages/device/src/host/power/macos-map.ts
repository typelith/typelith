import type { PowerStatus } from "../../power/contract.ts";
import { levelOf } from "./level.ts";

export interface Battery {
  current: number | null;
  maximum: number | null;
  state: string | null;
}

export function snapshotOf(battery: Battery | null, thermal: string): PowerStatus {
  // AC includes a full battery and a charge held back by optimized charging.
  const state = battery?.state;
  return {
    batteryLevel: levelOf(battery?.current ?? -1, battery?.maximum ?? 0),
    charging: state === "AC Power" ? true : state === "Battery Power" ? false : null,
    thermal: thermal === "nominal" || thermal === "fair" || thermal === "serious" || thermal === "critical" ? thermal : "unknown",
  };
}

export function assertionError(result: number) {
  switch (result >>> 0) {
    case 0xe00002c1: return "PERMISSION_DENIED"; // kIOReturnNotPrivileged
    case 0xe00002e2: return "SYSTEM_POLICY"; // kIOReturnNotPermitted
    case 0xe00002c7: return "UNSUPPORTED_OS"; // kIOReturnUnsupported
    case 0xe00002e3: return "HARDWARE_UNAVAILABLE"; // kIOReturnNoPower
    default: return "INTERNAL";
  }
}
