// UPower / power-profiles-daemon values → the @lapisui/device/power contract (no bus; unit-tested).
import type { PowerStatus } from "../../power/contract.ts";

/** org.freedesktop.UPower.Device.State: 0 unknown, 1 charging, 2 discharging, 3 empty, 4 fully charged, 5 pending charge, 6 pending discharge. */
export function chargingOf(present: boolean, state: number): boolean | null {
  if (!present) return null;
  switch (state) {
    case 1: case 4: case 5: return true; // on mains: charging, full, or waiting to charge
    case 2: case 3: case 6: return false; // running on the battery
    default: return null;
  }
}

/** DisplayDevice.Percentage is 0–100; the contract is 0–1, null without a battery. */
export function levelOf(present: boolean, percentage: number): number | null {
  if (!present || !Number.isFinite(percentage)) return null;
  return Math.min(1, Math.max(0, percentage / 100));
}

/**
 * power-profiles-daemon's PerformanceDegraded: "" none, "lap-detected", "high-operating-temperature". Only the latter is
 * thermal; the daemon is the only thermal signal on a Linux desktop, so without it (undefined) the state is unknown.
 */
export function thermalOf(degraded: string | undefined): PowerStatus["thermal"] {
  if (degraded === undefined) return "unknown";
  return degraded === "high-operating-temperature" ? "serious" : "nominal";
}
