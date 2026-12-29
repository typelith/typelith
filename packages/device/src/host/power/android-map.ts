// The sticky ACTION_BATTERY_CHANGED extras → the @lapisui/device/power contract (android.ts; unit-tested without a device).
import type * as Contract from "../../power/contract.ts";

/** BatteryManager.BATTERY_STATUS_*: CHARGING and FULL are "on a charger"; DISCHARGING / NOT_CHARGING / UNKNOWN are not (or not known). */
const CHARGING = 2, FULL = 5, UNKNOWN = 1;

/** `EXTRA_LEVEL / EXTRA_SCALE` as a 0..1 fraction; null when the broadcast has no battery (-1 extras, scale 0). */
export function levelOf(level: number, scale: number): number | null {
  if (level < 0 || scale <= 0) return null;
  return Math.min(1, level / scale);
}

/** `EXTRA_PRESENT` false means no battery at all: nothing to report. `EXTRA_STATUS` UNKNOWN: unknown, not "false". */
export function chargingOf(present: boolean, status: number, plugged: number): boolean | null {
  if (!present) return null;
  if (status === UNKNOWN) return plugged !== 0 ? true : null;
  return status === CHARGING || status === FULL || (plugged !== 0 && status !== 3 && status !== 4);
}

/**
 * `PowerManager.getCurrentThermalStatus()` (THERMAL_STATUS_*: NONE 0, LIGHT 1, MODERATE 2, SEVERE 3, CRITICAL 4, EMERGENCY 5, SHUTDOWN 6)
 * on the contract's four levels. LIGHT / MODERATE are throttling the user may not notice: `fair`; SEVERE is heavy throttling:
 * `serious`; CRITICAL and beyond are the platform acting to protect the device: `critical`. -1 (the call failed) and anything else: unknown.
 */
export function thermalOf(status: number): Contract.PowerStatus["thermal"] {
  if (status === 0) return "nominal";
  if (status === 1 || status === 2) return "fair";
  if (status === 3) return "serious";
  if (status >= 4 && status <= 6) return "critical";
  return "unknown";
}

export function snapshotOf(extras: { level: number; scale: number; status: number; plugged: number; present: boolean; thermal?: number }): Contract.PowerStatus {
  return {
    batteryLevel: extras.present ? levelOf(extras.level, extras.scale) : null,
    charging: chargingOf(extras.present, extras.status, extras.plugged),
    thermal: thermalOf(extras.thermal ?? -1),
  };
}
