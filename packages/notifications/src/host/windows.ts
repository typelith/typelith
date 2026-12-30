// Windows (@lapisui/notifications): WinRT ToastNotificationManager + Start Menu AUMID shortcut registration
//, projected from Windows.UI.winmd + Windows.Data.winmd into ../gen/windows-winrt.gen.ts via
// `lith bindgen winmd` (roots in ../../bindgen/windows/winrt.roots).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { type EventFeed, queuedFeed } from "@lapisui/capability-types/feed";
import { winrtTransport } from "@typelith/bindgen-windows";
import * as TABLE from "../gen/windows-winrt.winrt.gen.js";
import {
  ToastNotification, ToastNotificationManager, XmlDocument, installTransport,
  type ToastNotifier,
} from "../gen/windows-winrt.gen.js";
import { ensureAumid } from "./windows-aumid.js";
import { iconUrl } from "./icon-file.js";
import { shownActions } from "./actions.js";
import { clicked, hasWindow, manual, watchWindow } from "./click.js";

const ELEMENT_NOT_FOUND = "0x80070490";

installTransport(winrtTransport(TABLE));

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&apos;")
    // what XML 1.0 has no way to write: one of these and the whole toast is refused
    .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
}

function buildToastXml(notice: Contract.Notice, actions: NonNullable<Contract.Notice["actions"]>, icon: string | null): string {
  const title = xmlEscape(notice.title);
  // a progress bar has its own line of text, which the format requires
  const progress = notice.progress === undefined ? "" : `<progress value="${notice.progress}" status="${xmlEscape(notice.body ?? "")}"/>`;
  const body = notice.body && progress === "" ? `<text>${xmlEscape(notice.body)}</text>` : "";
  const image = icon === null ? "" : `<image placement="appLogoOverride" src="${xmlEscape(icon)}"/>`;
  let actionsXml = "";
  if (actions.length > 0) {
    const inputs: string[] = [];
    const buttons: string[] = [];
    for (const action of actions) {
      if (action.replyPlaceholder !== undefined) {
        inputs.push(`<input id="reply_${xmlEscape(action.id)}" type="text" placeHolderContent="${xmlEscape(action.replyPlaceholder)}"/>`);
      }
      buttons.push(`<action content="${xmlEscape(action.title)}" arguments="action:${xmlEscape(action.id)}" activationType="foreground"/>`);
    }
    actionsXml = `<actions>${inputs.join("")}${buttons.join("")}</actions>`;
  }
  return `<toast launch="notice:${xmlEscape(notice.id)}"><visual><binding template="ToastGeneric"><text>${title}</text>${body}${progress}${image}</binding></visual>${actionsXml}</toast>`;
}

/** A toast button has no attribute for it, and Microsoft does not document what one does on the lock screen, where toasts do appear. */
export async function canRequireAuthentication(): Promise<boolean> {
  return false;
}
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;

/** Tag and group name a toast, 64 characters each: a longer id goes on in the group. The channel is not part of it: an id replaces and removes its notice in any channel. */
const MAX_ID = 124;
const nameOf = (id: string): readonly [tag: string, group: string] => [id.slice(0, 64), "lith" + id.slice(64)];
/** The notices with a progress bar that were shown. */
const moving = new Set<string>();

function createNotifier(): ToastNotifier {
  const reg = ensureAumid();
  const notifier = reg.packaged
    ? ToastNotificationManager.createToastNotifier()
    : ToastNotificationManager.createToastNotifierWithId(reg.aumid);
  if (notifier === undefined) {
    throw new PlatformError("INTERNAL", new Error("ToastNotificationManager.createToastNotifier returned null"));
  }
  return notifier;
}

function wrapError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError("INTERNAL", err);
}

let deliverySeq = 1;
const pendingInteractions: Contract.Interaction[] = [];
const activeFeeds = new Set<EventFeed<Contract.Interaction>>();
// Keep active ToastNotification handles + event tokens alive only while an interactions() feed or a window is open
// so short-lived CLI processes exit cleanly once feeds are closed.
const liveToasts = new Set<{ toast: ToastNotification; detach(): void }>();

function detachUnneeded(): void {
  if (activeFeeds.size > 0 || hasWindow()) return;
  for (const entry of [...liveToasts]) {
    liveToasts.delete(entry);
    entry.detach();
  }
}

function publishInteraction(notificationId: string, actionId: string | null, reply: string | null): void {
  const deliveryId = "win-toast-" + String(deliverySeq++);
  const item: Contract.Interaction = {
    deliveryId,
    notificationId,
    actionId,
    reply,
    userAction: {},
    async ack(): Promise<void> {
      const idx = pendingInteractions.indexOf(item);
      if (idx >= 0) pendingInteractions.splice(idx, 1);
    },
  };
  pendingInteractions.push(item);
  for (const f of activeFeeds) f.push(item);
}

export async function getPermission(): Promise<Contract.NotificationPermission> {
  try {
    const notifier = createNotifier();
    try {
      try {
        const setting = notifier.getSetting();
        return setting.kind === "enabled" ? "granted" : "denied";
      } catch (inner) {
        // Unpackaged Win32 apps without a pre-existing Notifications\Settings\<aumid> registry key receive
        // ERROR_NOT_FOUND (0x80070490) from ToastNotifier.get_Setting even when desktop toasts are enabled.
        const msg = inner instanceof Error ? inner.message : String(inner);
        if (msg.includes(ELEMENT_NOT_FOUND)) return "granted";
        throw inner;
      }
    } finally {
      await notifier.close();
    }
  } catch (err) {
    throw wrapError(err);
  }
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.NotificationPermission> {
  // Windows does not show a runtime permission prompt for desktop toasts; report current system setting.
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

export async function createChannel(channel: Contract.Channel): Promise<void> {
  if (!channel.id) throw new PlatformError("UNSUPPORTED_OPTION", new Error("channel.id must be non-empty"));
}
createChannel satisfies typeof Contract.createChannel;

export async function show(notice: Contract.Notice): Promise<void> {
  if (notice.ongoing === true) throw new PlatformError("UNSUPPORTED_OPTION", "the user can always dismiss a toast");
  if (notice.id.length > MAX_ID) throw new PlatformError("UNSUPPORTED_OPTION", `an id has at most ${MAX_ID} characters`);
  if (typeof notice.progress === "number" && !(notice.progress >= 0 && notice.progress <= 1)) throw new PlatformError("UNSUPPORTED_OPTION", "progress is 0 to 1");
  const actions = shownActions(notice, false);
  watchWindow(detachUnneeded);
  try {
    const icon = notice.icon === undefined ? null : await iconUrl(notice.icon);
    const notifier = createNotifier();
    try {
      const doc = XmlDocument.create();
      let toast: ToastNotification;
      try {
        doc.loadXml(buildToastXml(notice, actions, icon));
        toast = ToastNotification.createToastNotification(doc);
      } finally {
        await doc.close();
      }
      const [tag, group] = nameOf(notice.id);
      if (tag !== "") toast.setTag(tag);
      toast.setGroup(group);
      if (notice.progress === undefined) moving.delete(notice.id);
      else if (moving.has(notice.id)) toast.setSuppressPopup(true); // an update makes no sound
      else moving.add(notice.id);
      if (activeFeeds.size > 0 || hasWindow()) {
        let detached = false;
        const tAct = toast.onActivated(async (sender, args) => {
          try {
            const command = args.getArguments();
            const action = actions.find(a => command === "action:" + a.id);
            let reply: string | undefined;
            if (action?.replyPlaceholder !== undefined) {
              const input = args.getUserInput() as ReadonlyMap<string, string | undefined> & { close?(): Promise<void> | void };
              try {
                reply = input.get("reply_" + action.id);
              } finally {
                await input.close?.();
              }
            }
            clicked(action?.id ?? null, {});
            publishInteraction(notice.id, action?.id ?? null, reply ?? null);
          } finally {
            await Promise.all([sender.close(), args.close()]);
            cleanup();
          }
        });
        const detach = (): void => {
          if (detached) return;
          detached = true;
          try {
            toast.offActivated(tAct);
            toast.offDismissed(tDis);
            toast.offFailed(tFail);
          } catch { /* best-effort */ }
          void toast.close();
        };
        const entry = { toast, detach };
        liveToasts.add(entry);
        const cleanup = (): void => {
          if (liveToasts.delete(entry)) detach();
        };
        const tDis = toast.onDismissed((sender, args) => {
          // dismissed by the user, the next one pops up again; one that timed out is still in the notification centre
          if (args.getReason().kind === "userCanceled") moving.delete(notice.id);
          void sender.close(); void args.close(); cleanup();
        });
        const tFail = toast.onFailed((sender, args) => { moving.delete(notice.id); void sender.close(); void args.close(); cleanup(); });
        try { notifier.show(toast); } catch (error) { moving.delete(notice.id); cleanup(); throw error; }
      } else {
        try {
          notifier.show(toast);
        } finally {
          await toast.close();
        }
      }
    } finally {
      await notifier.close();
    }
  } catch (err) {
    throw wrapError(err);
  }
}
show satisfies typeof Contract.show;

export async function cancel(id: string): Promise<void> {
  moving.delete(id);
  if (id.length > MAX_ID) return; // show refused it
  const [tag, group] = nameOf(id);
  try {
    const { aumid, packaged } = ensureAumid();
    const history = ToastNotificationManager.getHistory();
    if (history === undefined) throw new PlatformError("INTERNAL", "ToastNotificationManager.History is null");
    try {
      if (packaged) history.removeGroupedTag(tag, group);
      else history.removeGroupedTagWithId(tag, group, aumid);
    } finally {
      await history.close();
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes(ELEMENT_NOT_FOUND)) return; // it is not shown
    throw wrapError(err);
  }
}
cancel satisfies typeof Contract.cancel;

export async function interactions(options: Contract.InteractionOptions = {}): Promise<Feed<Contract.Interaction>> {
  const feed: EventFeed<Contract.Interaction> = queuedFeed<Contract.Interaction>(() => {
    manual.delete(feed);
    activeFeeds.delete(feed);
    detachUnneeded();
  });
  for (const item of pendingInteractions) feed.push(item);
  activeFeeds.add(feed);
  if (options.activateWindow === false) manual.add(feed);
  return feed;
}
interactions satisfies typeof Contract.interactions;
