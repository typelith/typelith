// macOS: UNUserNotificationCenter through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh) and
// @typelith/bindgen-darwin. No channels (a channel is its importance: a low one is silent), no inline reply, no ongoing notice or
// progress bar. A click that started the program is not delivered (notification cold start).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as UN from "../gen/macos.gen.js";
import { shownActions } from "./actions.js";

const DEFAULT_ACTION = "com.apple.UNNotificationDefaultActionIdentifier";
const DISMISS_ACTION = "com.apple.UNNotificationDismissActionIdentifier";
// UNAuthorizationOptions badge | sound | alert; UNNotificationPresentationOptions sound | list | banner
const AUTHORIZE = 7n;
const PRESENT = 26n;

const channels = new Map<string, Contract.Channel>();
/** setNotificationCategories replaces the whole set, so every one this program made is kept. */
const categories = new Map<string, UN.UNNotificationCategory>();
const feeds = new Set<EventFeed<Contract.Interaction>>();
let shared: UN.UNUserNotificationCenter | undefined;
let delegate: UN.Lith_UNUserNotificationCenterDelegate | undefined;
let delivery = 0;

function center(): UN.UNUserNotificationCenter {
  // Outside an application bundle +currentNotificationCenter raises an Objective-C exception, which ends the process.
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "notifications need an application bundle");
  if (shared === undefined) {
    UN.installTransport(swiftTransport("UserNotifications"));
    shared = UN.UNUserNotificationCenter.current();
  }
  return shared;
}

export async function getPermission(): Promise<Contract.NotificationPermission> {
  const settings = await center().notificationSettings();
  const status = settings.authorizationStatus().kind;
  await settings.close();
  return status === "notDetermined" ? "prompt" : status === "denied" ? "denied" : "granted";
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.NotificationPermission> {
  const c = center();
  await using options = UN.UNAuthorizationOptions.init(AUTHORIZE);
  try {
    await c.requestAuthorization(options);
  } catch (error) {
    // a refusal may come as an error: what the user chose is the answer
    if (await getPermission() === "prompt") throw error;
  }
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

export async function createChannel(channel: Contract.Channel): Promise<void> {
  if (channel.id === "") throw new PlatformError("UNSUPPORTED_OPTION");
  channels.set(channel.id, channel);
}
createChannel satisfies typeof Contract.createChannel;

async function categoryOf(actions: NonNullable<Contract.Notice["actions"]>): Promise<string> {
  if (actions.some(a => a.replyPlaceholder !== undefined)) throw new PlatformError("UNSUPPORTED_OPTION", "macOS: no inline reply");
  const id = "lith:" + JSON.stringify(actions.map(a => [a.id, a.title]));
  if (categories.has(id)) return id;
  await using none = UN.UNNotificationActionOptions.init(0n);
  const made = actions.map(a => UN.UNNotificationAction.initIdentifierTitleOptions(a.id, a.title, none));
  await using options = UN.UNNotificationCategoryOptions.init(0n);
  categories.set(id, UN.UNNotificationCategory.initIdentifierActionsIntentIdentifiersOptions(id, made, [], options));
  for (const action of made) await action.close();
  center().setNotificationCategories([...categories.values()]);
  return id;
}

export async function show(notice: Contract.Notice): Promise<void> {
  const c = center();
  if (notice.ongoing === true || notice.progress !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "macOS: no ongoing notice or progress bar");
  let channel: Contract.Channel | undefined;
  if (notice.channelId !== undefined) {
    channel = channels.get(notice.channelId);
    if (channel === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `unknown channel ${notice.channelId}`);
  }
  if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED", "notifications are not allowed");
  const actions = shownActions(notice, false);
  await using content = UN.UNMutableNotificationContent.init();
  content.setTitle(notice.title);
  content.setBody(notice.body ?? "");
  if (actions.length > 0) content.setCategoryIdentifier(await categoryOf(actions));
  if (channel?.importance !== "low") {
    await using sound = UN.UNNotificationSound.default_();
    content.setSound(sound);
  }
  // Swift's subclass is not one in the generated TypeScript: the same handle, seen as the superclass (content closes it)
  await using request = UN.UNNotificationRequest.init(notice.id, new UN.UNNotificationContent(content.handle), undefined);
  await c.add(request);
}
show satisfies typeof Contract.show;

export async function cancel(id: string): Promise<void> {
  const c = center();
  c.removePendingNotificationRequests([id]);
  c.removeDeliveredNotifications([id]);
}
cancel satisfies typeof Contract.cancel;

/** `completion` answers the system; only `ack` does, when somebody is there to take the interaction. */
function received(response: UN.UNNotificationResponse, completion: UN.Lith_UNUserNotificationCenterDelegate_didReceive): void {
  const notification = response.notification();
  const request = notification.request();
  const notificationId = request.identifier();
  const pressed = response.actionIdentifier();
  void request.close();
  void notification.close();
  void response.close();
  let answered = false;
  const ack = async (): Promise<void> => {
    if (answered) return;
    answered = true;
    completion.call();
    await completion.close();
  };
  if (pressed === DISMISS_ACTION || feeds.size === 0) { void ack(); return; }
  const interaction = { deliveryId: `${notificationId}:${delivery++}`, notificationId, actionId: pressed === DEFAULT_ACTION ? null : pressed,
    reply: null, userAction: {}, ack };
  for (const feed of feeds) feed.push(interaction);
}

/** The delegate: banners while the program is in front, and what the user does with a notice. */
function listen(): void {
  if (delegate !== undefined) return;
  const c = center();
  delegate = UN.Lith_UNUserNotificationCenterDelegate.init(
    (from, notification, completion) => {
      const options = UN.UNNotificationPresentationOptions.init(PRESENT);
      completion.call(options);
      for (const handle of [options, completion, notification, from]) void handle.close();
    },
    (from, response, completion) => { void from.close(); received(response, completion); },
    (from, notification) => { void from.close(); void notification?.close(); },
  );
  c.setDelegate(delegate);
}

export async function interactions(_options?: Contract.InteractionOptions): Promise<Feed<Contract.Interaction>> {
  listen();
  const feed: EventFeed<Contract.Interaction> = queuedFeed<Contract.Interaction>(async () => {
    feeds.delete(feed);
    if (feeds.size > 0 || delegate === undefined) return;
    // releasing the delegate drops its functions, which lets the program end
    center().setDelegate(undefined);
    await delegate.close();
    delegate = undefined;
  });
  feeds.add(feed);
  return feed;
}
interactions satisfies typeof Contract.interactions;

export async function canRequireAuthentication(): Promise<boolean> { return false; }
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;
