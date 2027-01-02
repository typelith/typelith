// macOS: UNUserNotificationCenter through `lith bindgen objc --ffi` (../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// No channels (a channel is its importance: a low one is silent), no inline reply, no ongoing notice or progress bar.
// A click that started the program is not delivered (notification cold start).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { objcError } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import { execPath } from "lith:process";
import * as UN from "../gen/macos.gen.js";
import { checkNotice } from "./actions.js";
import { actionIdOf, actionKey, alarmInterval, permissionOf } from "./macos-map.js";

const AUTHORIZE = UN.UNAuthorizationOptionBadge | UN.UNAuthorizationOptionSound | UN.UNAuthorizationOptionAlert;
// UNNotificationPresentationOptions sound (2) | list (8) | banner (16)
const PRESENT = 26n;

const channels = new Map<string, Contract.Channel>();
let updates = Promise.resolve();
const feeds = new Set<EventFeed<Contract.Interaction>>();
let shared: UN.UNUserNotificationCenter | undefined;
let listening = false;
let delivery = 0;

// UserNotifications.framework does not register UNUserNotificationCenterDelegate in objc_getProtocol unless another
// framework like AppKit is loaded, so we extend NSObject once.
let delegateClass: objc.Extension<"NSObject"> | undefined;
let delegateObject: objc.Instance<"id<UNUserNotificationCenterDelegate>"> | undefined;

export function notificationDelegate(): objc.Instance<"id<UNUserNotificationCenterDelegate>"> {
  if (delegateObject === undefined) {
    delegateClass = objc.find("NSObject").extend({
      methods: {
        "userNotificationCenter:willPresentNotification:withCompletionHandler:": {
          arguments: ["UNUserNotificationCenter", "UNNotification", { block: ["NSUInteger"], return: "void" }],
          return: "void",
          call(self, from, notification, completion) {
            self.close();
            from.close();
            notification.close();
            completion(PRESENT);
          },
        },
        "userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:": {
          arguments: ["UNUserNotificationCenter", "UNNotificationResponse", { block: [], return: "void" }],
          return: "void",
          call(self, from, response, completion) {
            self.close();
            from.close();
            received(new UN.UNNotificationResponse(response), completion);
          },
        },
        "userNotificationCenter:openSettingsForNotification:": {
          arguments: ["UNUserNotificationCenter", "UNNotification?"],
          return: "void",
          call(self, from, notification) {
            self.close();
            from.close();
            notification?.close();
          },
        },
      },
    });
    using raw = delegateClass.constructorMethod("init", { arguments: [] })();
    delegateObject = raw.as("id<UNUserNotificationCenterDelegate>");
  }
  return delegateObject;
}

function center(): UN.UNUserNotificationCenter {
  // Outside an application bundle +currentNotificationCenter raises an Objective-C exception, which ends the process.
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "notifications need an application bundle");
  shared ??= UN.UNUserNotificationCenter.currentNotificationCenter();
  return shared;
}

export async function getPermission(): Promise<Contract.NotificationPermission> {
  const c = center();
  using settings = await new Promise<UN.UNNotificationSettings>(resolve => {
    c.getNotificationSettingsWithCompletionHandler(s => resolve(new UN.UNNotificationSettings(s)));
  });
  return permissionOf(settings.authorizationStatus);
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.NotificationPermission> {
  const c = center();
  try {
    await new Promise<boolean>((resolve, reject) => {
      c.requestAuthorizationWithOptionsCompletionHandler(AUTHORIZE, (granted, error) => {
        if (error !== null) reject(error);
        else resolve(granted);
      });
    });
  } catch (error) {
    // a refusal may come as an error: what the user chose is the answer
    if (await getPermission() === "prompt") throw objcError(error);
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
  const made: UN.UNNotificationAction[] = [];
  const categories = [...await new Promise<Set<objc.Instance<"UNNotificationCategory">>>(resolve => {
    center().getNotificationCategoriesWithCompletionHandler(resolve);
  })].map(c => new UN.UNNotificationCategory(c));
  try {
    if (categories.some(c => c.identifier === id)) return id;
    for (const [key, title] of buttons) made.push(UN.UNNotificationAction.actionWithIdentifierTitleOptions(key, title, 0n));
    using category = UN.UNNotificationCategory.categoryWithIdentifierActionsIntentIdentifiersOptions(id, made, [], 0n);
    center().setNotificationCategories(new Set([...categories, category]));
  } finally {
    for (const action of made) action.close();
    for (const category of categories) category.close();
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
  using request = await requestFor(notice, channel?.importance === "low", category, epochMs);
  try {
    // The center replaces a pending request with this identifier in one operation.
    await new Promise<void>((resolve, reject) => {
      center().addNotificationRequestWithCompletionHandler(request, error => {
        if (error !== null) reject(error);
        else resolve();
      });
    });
  } catch (error) {
    // Permission can change between notificationSettings and add.
    if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED", error);
    throw objcError(error);
  }
}

/** The request owns copies of its content and trigger. Only the original handles need closing here. */
export async function requestFor(notice: Contract.Notice, silent: boolean, category?: string, epochMs?: number): Promise<UN.UNNotificationRequest> {
  using content = UN.UNMutableNotificationContent.init();
  content.title = notice.title;
  content.body = notice.body ?? "";
  if (category !== undefined) content.categoryIdentifier = category;
  if (!silent) {
    using sound = UN.UNNotificationSound.defaultSound;
    content.sound = sound;
  }
  if (epochMs === undefined) return UN.UNNotificationRequest.requestWithIdentifierContentTrigger(notice.id, content, null);
  // Permission and category registration may have taken time. Measure the remaining interval here.
  using trigger = UN.UNTimeIntervalNotificationTrigger.triggerWithTimeIntervalRepeats(alarmInterval(epochMs, Date.now()), false);
  return UN.UNNotificationRequest.requestWithIdentifierContentTrigger(notice.id, content, trigger);
}

export async function show(notice: Contract.Notice): Promise<void> {
  await addNotice(notice);
}
show satisfies typeof Contract.show;

export function removeNotice(id: string, delivered: boolean): Promise<void> {
  return inOrder(async () => {
    const c = center();
    c.removePendingNotificationRequestsWithIdentifiers([id]);
    if (delivered) c.removeDeliveredNotificationsWithIdentifiers([id]);
  });
}

export function cancel(id: string): Promise<void> {
  return removeNotice(id, true);
}
cancel satisfies typeof Contract.cancel;

/** `completion` answers the system; only `ack` does, when somebody is there to take the interaction. */
function received(response: UN.UNNotificationResponse, completion: () => void): void {
  using resp = response;
  using notification = resp.notification;
  using request = notification.request;
  const notificationId = request.identifier;
  const actionId = actionIdOf(resp.actionIdentifier);
  let answered = false;
  const ack = async (): Promise<void> => {
    if (answered) return;
    answered = true;
    completion();
  };
  if (actionId === undefined || feeds.size === 0) { void ack(); return; }
  const interaction = { deliveryId: `${notificationId}:${delivery++}`, notificationId, actionId,
    reply: null, userAction: {}, ack };
  for (const feed of feeds) feed.push(interaction);
}

/** The delegate: banners while the program is in front, and what the user does with a notice. */
function listen(): void {
  if (listening) return;
  const c = center();
  c.delegate = notificationDelegate();
  delegateClass!.ref();
  listening = true;
}

export async function interactions(_options?: Contract.InteractionOptions): Promise<Feed<Contract.Interaction>> {
  listen();
  const feed: EventFeed<Contract.Interaction> = queuedFeed<Contract.Interaction>(async () => {
    feeds.delete(feed);
    if (feeds.size > 0 || !listening) return;
    listening = false;
    center().delegate = null;
    delegateClass?.unref();
  });
  feeds.add(feed);
  return feed;
}
interactions satisfies typeof Contract.interactions;

export async function canRequireAuthentication(): Promise<boolean> { return false; }
canRequireAuthentication satisfies typeof Contract.canRequireAuthentication;
