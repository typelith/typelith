// Android: @lapisui/notifications over `jni` of `lith:ffi` on NotificationManager, Notification.Builder,
// Notification.Action.Builder, RemoteInput.Builder, and LapisReceiver (interactions + PendingIntent factory).
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { application, hasPermission, permissionAsked, requestPermissions, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Build_VERSION, Icon, LapisReceiver, LapisReceiver_InteractionListener, Notification_Action_Builder,
  Notification_BigTextStyle, Notification_Builder, NotificationChannel, NotificationManager, R_drawable,
  RemoteInput_Builder,
} from "../gen/android.gen.js";
import { iconBytes } from "./icon.js";
import { shownActions } from "./actions.js";
import {
  API_ACTION_AUTHENTICATION, API_POST_NOTIFICATIONS, DEFAULT_CHANNEL, IMPORTANCE, checkNotice,
  decodeInteractionLine, permissionOf, requireChannel, thousandths,
} from "./android-map.js";

const NOTIFICATION_SERVICE = "notification"; // Context.NOTIFICATION_SERVICE
const POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS";
const REPLY_KEY = "lith.reply";

function manager(): NotificationManager {
  using raw = systemService(NOTIFICATION_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return new NotificationManager(raw.as("android.app.NotificationManager"));
}

export const getPermission: typeof Contract.getPermission = async () => {
  try {
    using nm = manager();
    const sdk = Build_VERSION.SDK_INT;
    const granted = sdk >= API_POST_NOTIFICATIONS ? hasPermission(POST_NOTIFICATIONS) : undefined;
    return permissionOf(nm.areNotificationsEnabled(), sdk, granted, permissionAsked(POST_NOTIFICATIONS));
  } catch (e) {
    throw javaError(e);
  }
};

export const requestPermission: typeof Contract.requestPermission = async () => {
  const current = await getPermission();
  if (current === "granted") return current;
  if (Build_VERSION.SDK_INT < API_POST_NOTIFICATIONS) return current;
  await requestPermissions([POST_NOTIFICATIONS], "show the notification permission dialog");
  return getPermission();
};

async function createChannelOn(nm: NotificationManager, channel: Contract.Channel): Promise<void> {
  using c = NotificationChannel.create(channel.id, channel.name, IMPORTANCE[channel.importance]);
  await nm.createNotificationChannel(c);
}

export const createChannel: typeof Contract.createChannel = async channel => {
  if (channel.id === "") throw new PlatformError("UNSUPPORTED_OPTION", "channel.id must be non-empty");
  try {
    using nm = manager();
    await createChannelOn(nm, channel);
  } catch (e) {
    throw javaError(e);
  }
};

export const canRequireAuthentication: typeof Contract.canRequireAuthentication = async () => {
  application(); // ensures a Java VM and Android application Context exist
  return Build_VERSION.SDK_INT >= API_ACTION_AUTHENTICATION;
};

/** A builder's setter answers a second handle to the builder: a notice that is shown again and again must not keep them. */
const set = (same: { close(): void } | null): void => { same?.close(); };

export const show: typeof Contract.show = async notice => {
  checkNotice(notice);
  if ((await getPermission()) !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const icon = notice.icon === undefined ? undefined : await iconBytes(notice.icon);
  const canAuth = await canRequireAuthentication();
  const app = application();
  try {
    using nm = manager();
    if (notice.channelId === undefined) await createChannelOn(nm, DEFAULT_CHANNEL);
    const channelId = notice.channelId ?? DEFAULT_CHANNEL.id;
    requireChannel(await nm.getNotificationChannel(channelId), channelId);
    using builder = Notification_Builder.create(app, channelId);
    set(builder.setContentTitle(notice.title));
    if (notice.body !== undefined) {
      set(builder.setContentText(notice.body)); // one line, while the notice is folded
      using whole = Notification_BigTextStyle.create();
      set(whole.bigText(notice.body));
      set(builder.setStyle(whole));
    }
    if (icon === undefined) set(builder.setSmallIcon(R_drawable.ic_dialog_info));
    else {
      using image = Icon.createWithData(icon, 0, icon.length);
      if (image === null) throw new PlatformError("INTERNAL");
      set(builder.setSmallIconIcon(image));
    }
    set(builder.setAutoCancel(notice.ongoing !== true));
    if (notice.ongoing === true) set(builder.setOngoing(true));
    if (notice.progress !== undefined) set(builder.setProgress(1000, Math.max(0, thousandths(notice.progress)), notice.progress === "indeterminate"));
    if (notice.ongoing === true || notice.progress !== undefined) set(builder.setOnlyAlertOnce(true));
    using tapPi = LapisReceiver.notificationPendingIntent(app, notice.id, null, false);
    if (tapPi !== null) set(builder.setContentIntent(tapPi));
    for (const action of shownActions(notice, canAuth)) {
      const hasReply = action.replyPlaceholder !== undefined;
      using pi = LapisReceiver.notificationPendingIntent(app, notice.id, action.id, hasReply);
      if (pi === null) throw new PlatformError("INTERNAL", "failed to create action PendingIntent");
      using ab = Notification_Action_Builder.create(0, action.title, pi);
      if (action.authenticationRequired === true) LapisReceiver.requireAuthentication(ab);
      if (hasReply) {
        using rb = RemoteInput_Builder.create(REPLY_KEY);
        set(rb.setLabel(action.replyPlaceholder ?? null));
        using ri = rb.build();
        if (ri !== null) set(ab.addRemoteInput(ri));
      }
      using builtAction = ab.build();
      if (builtAction !== null) set(builder.addAction(builtAction));
    }
    using built = builder.build();
    if (built === null) throw new PlatformError("INTERNAL");
    await nm.notify(notice.id, 0, built);
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
};

export const cancel: typeof Contract.cancel = async id => {
  try {
    using nm = manager();
    await nm.cancel(id, 0);
  } catch (e) {
    throw javaError(e);
  }
};

export const interactions: typeof Contract.interactions = async () => {
  const app = application();
  const seen = new Set<string>();
  let token = 0;
  let listener: jni.Implementation<"lith.lapis.LapisReceiver$InteractionListener"> | null = null;
  const feed = queuedFeed<Contract.Interaction>(() => {
    if (token !== 0) {
      const t = token; token = 0;
      try { LapisReceiver.removeInteractionListener(t); } catch {}
    }
    listener?.close();
    listener = null;
  });
  const push = (deliveryId: string, notificationId: string, actionId: string | null, reply: string | null): void => {
    if (seen.has(deliveryId)) return;
    seen.add(deliveryId);
    feed.push({
      deliveryId, notificationId, actionId, reply,
      userAction: {},
      ack: async () => {
        try { await LapisReceiver.ackInteraction(app, deliveryId); }
        catch (e) { throw javaError(e); }
      },
    });
  };
  // BroadcastReceiver.onReceive runs on Android's UI thread: timeout: 0 avoids blocking it.
  listener = LapisReceiver_InteractionListener.implement({
    onInteraction(deliveryId, notificationId, actionId, reply) {
      if (deliveryId !== null && notificationId !== null) push(deliveryId, notificationId, actionId, reply);
    },
  }, 0).ref();
  try {
    token = LapisReceiver.addInteractionListener(listener);
    for (const line of (await LapisReceiver.pendingInteractions(app)) ?? []) {
      if (line === null) continue;
      const parsed = decodeInteractionLine(line);
      if (parsed !== undefined) push(parsed.deliveryId, parsed.notificationId, parsed.actionId, parsed.reply);
    }
  } catch (e) {
    await feed.close();
    throw javaError(e);
  }
  return feed;
};
