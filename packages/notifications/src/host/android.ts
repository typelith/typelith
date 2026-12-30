import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
// Android: @lapisui/notifications over the real JNI bridge (@typelith/bindgen-android). NotificationManager via Context.getSystemService
// (`--cast`), channels (API 26+), Notification.Builder + Action.Builder + RemoteInput.Builder + LapisReceiver PendingIntents,
// runtime permission flow via LapisHost.requestRuntimePermissions, and durable at-least-once interactions() via LapisReceiver.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Lease } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { Build_VERSION, Icon, LapisHost, LapisReceiver, Notification_Action_Builder, Notification_BigTextStyle, Notification_Builder, NotificationChannel, R_drawable, RemoteInput_Builder, type NotificationManager } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { iconBytes } from "./icon.js";
import { shownActions } from "./actions.js";
import { API_ACTION_AUTHENTICATION, API_POST_NOTIFICATIONS, DEFAULT_CHANNEL, IMPORTANCE, checkNotice, decodeInteractionLine, permissionOf, requireChannel, thousandths } from "./android-map.js";

const NOTIFICATION_SERVICE = "notification"; // Context.NOTIFICATION_SERVICE
const POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS";
const REPLY_KEY = "lith.reply";
const PERMISSION_GRANTED = 0;

function manager(): NotificationManager {
  const nm = applicationContext().getSystemService(NOTIFICATION_SERVICE);
  if (nm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return nm;
}

export const getPermission: typeof Contract.getPermission = async () => {
  const nm = manager();
  try {
    const sdk = Build_VERSION.SDK_INT();
    const granted = sdk >= API_POST_NOTIFICATIONS ? applicationContext().checkSelfPermission(POST_NOTIFICATIONS) === PERMISSION_GRANTED : undefined;
    return permissionOf(nm.areNotificationsEnabled(), sdk, granted, LapisHost.permissionAsked(POST_NOTIFICATIONS));
  } finally {
    void nm.close();
  }
};

export const requestPermission: typeof Contract.requestPermission = async () => {
  const current = await getPermission();
  if (current === "granted") return current;
  if (Build_VERSION.SDK_INT() < API_POST_NOTIFICATIONS) return current;
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [POST_NOTIFICATIONS], "show the notification permission dialog");
  return getPermission();
};

function createChannelOn(nm: NotificationManager, channel: Contract.Channel): void {
  const c = NotificationChannel.init(channel.id, channel.name, IMPORTANCE[channel.importance]);
  try { nm.createNotificationChannel(c); } finally { void c.close(); }
}

export const createChannel: typeof Contract.createChannel = async channel => {
  if (channel.id === "") throw new PlatformError("UNSUPPORTED_OPTION", "channel.id must be non-empty");
  const nm = manager();
  try { createChannelOn(nm, channel); } finally { void nm.close(); }
};

export const canRequireAuthentication: typeof Contract.canRequireAuthentication = async () => {
  applicationContext(); // connects the bindings: this may be the first call
  return Build_VERSION.SDK_INT() >= API_ACTION_AUTHENTICATION;
};

/** A builder's setter answers a second handle to the builder: a notice that is shown again and again must not keep them. */
const set = (same: Lease | undefined): void => { void same?.close(); };

export const show: typeof Contract.show = async notice => {
  checkNotice(notice);
  if ((await getPermission()) !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const icon = notice.icon === undefined ? undefined : await iconBytes(notice.icon);
  const app = applicationContext();
  const nm = manager();
  try {
    if (notice.channelId === undefined) createChannelOn(nm, DEFAULT_CHANNEL);
    requireChannel(nm.getNotificationChannel(notice.channelId ?? DEFAULT_CHANNEL.id), notice.channelId ?? DEFAULT_CHANNEL.id);
    const builder = Notification_Builder.initContextString(app, notice.channelId ?? DEFAULT_CHANNEL.id);
    try {
      set(builder.setContentTitle(notice.title));
      if (notice.body !== undefined) {
        set(builder.setContentText(notice.body)); // one line, while the notice is folded
        const whole = Notification_BigTextStyle.init();
        try {
          set(whole.bigText(notice.body));
          set(builder.setStyle(whole));
        } finally {
          void whole.close();
        }
      }
      if (icon === undefined) set(builder.setSmallIcon(R_drawable.ic_dialog_info()));
      else {
        const image = Icon.createWithData(icon, 0, icon.length);
        if (image === undefined) throw new PlatformError("INTERNAL");
        try { set(builder.setSmallIconIcon(image)); } finally { void image.close(); }
      }
      set(builder.setAutoCancel(notice.ongoing !== true));
      if (notice.ongoing === true) set(builder.setOngoing(true));
      if (notice.progress !== undefined) set(builder.setProgress(1000, Math.max(0, thousandths(notice.progress)), notice.progress === "indeterminate"));
      if (notice.ongoing === true || notice.progress !== undefined) set(builder.setOnlyAlertOnce(true));
      const tapPi = LapisReceiver.notificationPendingIntent(app, notice.id, undefined, false);
      if (tapPi !== undefined) {
        try { set(builder.setContentIntent(tapPi)); } finally { void tapPi.close(); }
      }
      for (const action of shownActions(notice, await canRequireAuthentication())) {
        const hasReply = action.replyPlaceholder !== undefined;
        const pi = LapisReceiver.notificationPendingIntent(app, notice.id, action.id, hasReply);
        if (pi === undefined) throw new PlatformError("INTERNAL", "failed to create action PendingIntent");
        const ab = Notification_Action_Builder.initIntCharSequencePendingIntent(0, action.title, pi);
        try {
          if (action.authenticationRequired === true) LapisReceiver.requireAuthentication(ab);
          if (hasReply) {
            const rb = RemoteInput_Builder.init(REPLY_KEY);
            try {
              set(rb.setLabel(action.replyPlaceholder));
              const ri = rb.build();
              try { set(ab.addRemoteInput(ri)); } finally { void ri.close(); }
            } finally {
              void rb.close();
            }
          }
          const builtAction = ab.build();
          try { set(builder.addAction(builtAction)); } finally { void builtAction.close(); }
        } finally {
          void ab.close();
          void pi.close();
        }
      }
      const built = builder.build();
      if (built === undefined) throw new PlatformError("INTERNAL");
      try { nm.notifyStringIntNotification(notice.id, 0, built); } finally { void built.close(); }
    } finally {
      void builder.close();
    }
  } finally {
    void nm.close();
  }
};

export const cancel: typeof Contract.cancel = async id => {
  const nm = manager();
  try { nm.cancelStringInt(id, 0); } finally { void nm.close(); }
};

export const interactions: typeof Contract.interactions = async () => {
  const app = applicationContext();
  const seen = new Set<string>();
  let token = 0;
  const feed = queuedFeed<Contract.Interaction>(() => {
    LapisReceiver.removeInteractionListener(token);
  });
  const push = (deliveryId: string, notificationId: string, actionId: string | null, reply: string | null): void => {
    if (seen.has(deliveryId)) return;
    seen.add(deliveryId);
    feed.push({
      deliveryId, notificationId, actionId, reply,
      userAction: {},
      ack: async () => { LapisReceiver.ackInteraction(app, deliveryId); },
    });
  };
  token = LapisReceiver.addInteractionListener((deliveryId, notificationId, actionId, reply) => {
    if (deliveryId !== undefined && notificationId !== undefined) push(deliveryId, notificationId, actionId ?? null, reply ?? null);
  });
  try {
    for (const line of LapisReceiver.pendingInteractions(app) ?? []) {
      if (line === undefined) continue;
      const parsed = decodeInteractionLine(line);
      if (parsed !== undefined) push(parsed.deliveryId, parsed.notificationId, parsed.actionId, parsed.reply);
    }
  } catch (e) {
    await feed.close();
    throw e;
  }
  return feed;
};
