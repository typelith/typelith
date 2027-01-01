// macOS: UNUserNotificationCenter through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh) and
// @typelith/bindgen-darwin. No channels (a channel is its importance: a low one is silent), no inline reply, no ongoing notice or
// progress bar. A click that started the program is not delivered (notification cold start).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as UN from "../gen/macos.gen.js";
import { checkNotice } from "./actions.js";
import { actionIdOf, actionKey, alarmInterval, permissionOf } from "./macos-map.js";

// UNAuthorizationOptions badge | sound | alert; UNNotificationPresentationOptions sound | list | banner
const AUTHORIZE = 7n;
const PRESENT = 26n;

const channels = new Map<string, Contract.Channel>();
let updates = Promise.resolve();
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
  await using settings = await center().notificationSettings();
  return permissionOf(settings.authorizationStatus());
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

/** Registration replaces the whole set. Keep categories of alarms scheduled in earlier runs too. */
async function categoryOf(actions: NonNullable<Contract.Notice["actions"]>): Promise<string> {
  const buttons = actions.map(a => [actionKey(a.id), a.title] as const);
  const id = "lith:" + JSON.stringify(buttons);
  await using none = UN.UNNotificationActionOptions.init(0n);
  await using options = UN.UNNotificationCategoryOptions.init(0n);
  const made: UN.UNNotificationAction[] = [];
  const categories = await center().notificationCategories();
  try {
    if (categories.some(c => c.identifier() === id)) return id;
    for (const [key, title] of buttons) made.push(UN.UNNotificationAction.initIdentifierTitleOptions(key, title, none));
    await using category = UN.UNNotificationCategory.initIdentifierActionsIntentIdentifiersOptions(id, made, [], options);
    center().setNotificationCategories([...categories, category]);
  } finally {
    for (const action of made) await action.close();
    for (const category of categories) await category.close();
  }
  return id;
}

/** Two category updates must not overwrite one another, and a cancellation must wait for a pending add. */
function inOrder(work: () => Promise<void>): Promise<void> {
  const done = updates.then(work);
  updates = done.catch(() => {});
  return done;
}

export function addNotice(notice: Contract.Notice, epochMs?: number): Promise<void> {
  return inOrder(() => submit(notice, epochMs));
}

async function submit(notice: Contract.Notice, epochMs?: number): Promise<void> {
  const actions = checkNotice(notice, false);
  if (notice.ongoing === true || notice.progress !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "macOS: no ongoing notice or progress bar");
  if (notice.icon !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "macOS uses the application icon");
  if (actions.some(a => a.replyPlaceholder !== undefined)) throw new PlatformError("UNSUPPORTED_OPTION", "macOS: no inline reply");
  let channel: Contract.Channel | undefined;
  if (notice.channelId !== undefined) {
    channel = channels.get(notice.channelId);
    if (channel === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `unknown channel ${notice.channelId}`);
  }
  if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED", "notifications are not allowed");
  const category = actions.length > 0 ? await categoryOf(actions) : undefined;
  await using request = await requestFor(notice, channel?.importance === "low", category, epochMs);
  try {
    // The center replaces a pending request with this identifier in one operation.
    await center().add(request);
  } catch (error) {
    // Permission can change between notificationSettings and add.
    if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED", error);
    throw error;
  }
}

/** The request owns copies of its content and trigger. Only the original handles need closing here. */
export async function requestFor(notice: Contract.Notice, silent: boolean, category?: string, epochMs?: number): Promise<UN.UNNotificationRequest> {
  await using content = UN.UNMutableNotificationContent.init();
  content.setTitle(notice.title);
  content.setBody(notice.body ?? "");
  if (category !== undefined) content.setCategoryIdentifier(category);
  if (!silent) {
    await using sound = UN.UNNotificationSound.default_();
    content.setSound(sound);
  }
  const value = new UN.UNNotificationContent(content.handle);
  if (epochMs === undefined) return UN.UNNotificationRequest.init(notice.id, value, undefined);
  // Permission and category registration may have taken time. Measure the remaining interval here.
  await using trigger = UN.UNTimeIntervalNotificationTrigger.init(alarmInterval(epochMs, Date.now()), false);
  return UN.UNNotificationRequest.init(notice.id, value, new UN.UNNotificationTrigger(trigger.handle));
}

export async function show(notice: Contract.Notice): Promise<void> {
  await addNotice(notice);
}
show satisfies typeof Contract.show;

export function removeNotice(id: string, delivered: boolean): Promise<void> {
  return inOrder(async () => {
    const c = center();
    c.removePendingNotificationRequests([id]);
    if (delivered) c.removeDeliveredNotifications([id]);
  });
}

export function cancel(id: string): Promise<void> {
  return removeNotice(id, true);
}
cancel satisfies typeof Contract.cancel;

/** `completion` answers the system; only `ack` does, when somebody is there to take the interaction. */
function received(response: UN.UNNotificationResponse, completion: UN.Lith_UNUserNotificationCenterDelegate_didReceive): void {
  const notification = response.notification();
  const request = notification.request();
  const notificationId = request.identifier();
  const actionId = actionIdOf(response.actionIdentifier());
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
  if (actionId === undefined || feeds.size === 0) { void ack(); return; }
  const interaction = { deliveryId: `${notificationId}:${delivery++}`, notificationId, actionId,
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
    // A feed opened during release must install a fresh delegate.
    const previous = delegate;
    center().setDelegate(undefined);
    delegate = undefined;
    await previous.close();
  });
  feeds.add(feed);
  return feed;
}
interactions satisfies typeof Contract.interactions;

export async function canRequireAuthentication(): Promise<boolean> { return false; }
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;
