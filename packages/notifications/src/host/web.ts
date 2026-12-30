import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";
import { createChannel, interactions } from "./unsupported.js";
import { iconBytes } from "./icon.js";
import { shownActions } from "./actions.js";

export { createChannel, interactions };

function state(value: NotificationPermission): Contract.NotificationPermission {
  return value === "default" ? "prompt" : value;
}

export async function getPermission() {
  if (!globalThis.Notification) unsupported();
  return state(Notification.permission);
}

export async function requestPermission() {
  if (!globalThis.Notification?.requestPermission) unsupported();
  try { return state(await Notification.requestPermission()); }
  catch (error) { throw webError(error); }
}

/** A browser says nothing about notices on a locked screen. */
export async function canRequireAuthentication() { return false; }

const shown = new Map<string, Notification>();

export async function show(notice: Contract.Notice) {
  if (notice.channelId !== undefined || shownActions(notice, false).length > 0 || notice.ongoing === true || notice.progress !== undefined) {
    // No durable ack/reply journal in the page context; no progress bar in the Notifications API.
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const options: NotificationOptions = { tag: notice.id, data: { id: notice.id } };
  if (notice.body !== undefined) options.body = notice.body;
  if (notice.icon !== undefined) {
    const bytes = await iconBytes(notice.icon);
    options.icon = "data:image/png;base64," + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
  }
  try {
    const worker = await globalThis.navigator?.serviceWorker?.getRegistration();
    if (worker?.active) await worker.showNotification(notice.title, options);
    else shown.set(notice.id, new Notification(notice.title, options));
  } catch (error) { throw webError(error); }
}

export async function cancel(id: string) {
  shown.get(id)?.close();
  shown.delete(id);
  const worker = await globalThis.navigator?.serviceWorker?.getRegistration();
  for (const n of await worker?.getNotifications?.({ tag: id }) ?? []) n.close();
}

getPermission satisfies typeof Contract.getPermission;
requestPermission satisfies typeof Contract.requestPermission;
createChannel satisfies typeof Contract.createChannel;
show satisfies typeof Contract.show;
cancel satisfies typeof Contract.cancel;
interactions satisfies typeof Contract.interactions;
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;
