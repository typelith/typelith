import { PlatformError } from "@lapisui/capability-types";
import type { NotificationPermission } from "../contract.d.ts";
import type { UNAuthorizationStatus } from "../gen/macos.gen.js";
import { buttonId, buttonKey } from "./actions.js";

const DEFAULT_ACTION = "com.apple.UNNotificationDefaultActionIdentifier";
const DISMISS_ACTION = "com.apple.UNNotificationDismissActionIdentifier";

export function actionKey(id: string): string {
  return buttonKey(id, [DEFAULT_ACTION, DISMISS_ACTION]);
}

/** A dismissal has no interaction. A click on the notice has an interaction without a button. */
export function actionIdOf(key: string): string | null | undefined {
  if (key === DISMISS_ACTION) return undefined;
  return key === DEFAULT_ACTION ? null : buttonId(key);
}

export function permissionOf(status: UNAuthorizationStatus): NotificationPermission {
  switch (status.kind) {
    case "notDetermined": return "prompt";
    case "denied": return "denied";
    case "authorized": case "provisional": return "granted";
  }
}

/** Elapsed seconds keep the same target instant across a change of time zone. A time that has passed is delivered at once, as on Android:
 * the system refuses an interval of zero with an Objective-C exception, which ends the process. */
export function alarmInterval(epochMs: number, now: number): number {
  if (!Number.isFinite(epochMs) || epochMs <= 0 || epochMs > 8.64e15) {
    throw new PlatformError("UNSUPPORTED_OPTION", "an alarm needs a positive finite timestamp");
  }
  return Math.max(epochMs - now, 1) / 1000;
}
