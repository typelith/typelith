// The pure part of @lapisui/notifications on Android (android.ts; unit-tested without a device).
import { PlatformError } from "@lapisui/capability-types";
import { unescapeTsvField } from "@typelith/bindgen-android/resources";
import type * as Contract from "../contract.d.ts";
import { shownActions } from "./actions.js";

/** NotificationManager.IMPORTANCE_LOW / DEFAULT / HIGH (API constants). */
export const IMPORTANCE = { low: 2, default: 3, high: 4 } as const;
/** The channel a notice without `channelId` goes to; created on first use (API 26+ drops notifications without a channel). */
export const DEFAULT_CHANNEL: Contract.Channel = { id: "lith.default", name: "Notifications", importance: "default" };
export const API_POST_NOTIFICATIONS = 33;
/** Notification.Action.Builder.setAuthenticationRequired. */
export const API_ACTION_AUTHENTICATION = 31;

/**
 * `areNotificationsEnabled()` folds the POST_NOTIFICATIONS runtime permission (API 33+) and the user's per-app switch together.
 * On API 33+ an app that has not been asked yet reads false too: that is `prompt` (the dialog may still be shown); older systems
 * have no dialog, so false there is the user's `denied`.
 */
export function permissionOf(enabled: boolean, sdk: number, grantedRuntime: boolean | undefined, asked = false): Contract.NotificationPermission {
  if (enabled) return "granted";
  if (sdk >= API_POST_NOTIFICATIONS && grantedRuntime !== true && !asked) return "prompt";
  return "denied";
}

/** Android drops a notification whose channel does not exist or was turned off by the user, and reports nothing. */
export function requireChannel(channel: { getImportance(): number; close(): Promise<void> } | undefined, id: string): void {
  if (channel === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `unknown channel ${id}: create it with createChannel first`);
  try {
    if (channel.getImportance() === 0) throw new PlatformError("PERMISSION_DENIED", `the user turned the notification channel ${id} off`);
  } finally {
    void channel.close();
  }
}

export function checkNotice(notice: Contract.Notice): void {
  shownActions(notice, true); // the same rules as everywhere
  if (notice.id === "") throw new PlatformError("UNSUPPORTED_OPTION", "a notice has an id");
  if (typeof notice.progress === "number" && !(notice.progress >= 0 && notice.progress <= 1)) throw new PlatformError("UNSUPPORTED_OPTION", "progress is 0 to 1");
  for (const a of notice.actions ?? []) {
    if (a.id === "" || a.title === "") throw new PlatformError("UNSUPPORTED_OPTION", "a notification action needs an id and title");
  }
}

/** A progress for Notification.Builder.setProgress(1000, …): -1 none, -2 indeterminate. */
export function thousandths(progress: Contract.Notice["progress"]): number {
  return progress === undefined ? -1 : progress === "indeterminate" ? -2 : Math.round(progress * 1000);
}

export function checkAlarmTime(epochMs: number): bigint {
  if (!Number.isFinite(epochMs) || epochMs <= 0) throw new PlatformError("UNSUPPORTED_OPTION", "alarm epochMs must be a positive finite timestamp");
  return BigInt(Math.trunc(epochMs));
}

function escapeField(s: string | null | undefined): string {
  if (s === null || s === undefined) return "\\0";
  return s.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
}

export function encodeActionRow(action: { readonly id: string; readonly title: string; readonly replyPlaceholder?: string; readonly authenticationRequired?: boolean }): string {
  return `${escapeField(action.id)}\t${escapeField(action.title)}\t${escapeField(action.replyPlaceholder ?? null)}${action.authenticationRequired === true ? "\tlocked" : ""}`;
}

export interface ParsedInteraction {
  readonly deliveryId: string;
  readonly notificationId: string;
  readonly actionId: string | null;
  readonly reply: string | null;
}

export function decodeInteractionLine(line: string): ParsedInteraction | undefined {
  const parts = line.split("\t");
  if (parts.length < 4) return undefined;
  const deliveryId = unescapeTsvField(parts[0]!);
  const notificationId = unescapeTsvField(parts[1]!);
  if (deliveryId === null || notificationId === null) return undefined;
  return { deliveryId, notificationId, actionId: unescapeTsvField(parts[2]!), reply: unescapeTsvField(parts[3]!) };
}
