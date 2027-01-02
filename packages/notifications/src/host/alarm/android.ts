// Android alarms (@lapisui/notifications/alarm) over `jni` of `lith:ffi`:
//   canScheduleExactAlarms  SCHEDULE_EXACT_ALARM app-op (API 31+ special app access; always true below)
//   scheduleExact           verifies SCHEDULE_EXACT_ALARM and that notifications are allowed (PERMISSION_DENIED if not, never downgrades),
//                           persists to LapisReceiver for cold-start delivery + BOOT_COMPLETED recovery, schedules AlarmManager.setExactAndAllowWhileIdle
//   cancelExact             removes persisted alarm + cancels matching PendingIntent on AlarmManager
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  AlarmManager, AppOpsManager, Build_VERSION, Context, LapisReceiver, NotificationChannel,
  NotificationManager, Process,
} from "../../gen/android-alarm.gen.js";
import { iconBytes } from "../icon.js";
import { DEFAULT_CHANNEL, IMPORTANCE, checkAlarmTime, checkNotice, encodeActionRow, requireChannel } from "../android-map.js";

const ALARM_SERVICE = "alarm"; // Context.ALARM_SERVICE
const APP_OPS_SERVICE = "appops"; // Context.APP_OPS_SERVICE
const NOTIFICATION_SERVICE = "notification";
const OPSTR_SCHEDULE_EXACT_ALARM = "android:schedule_exact_alarm";
const MODE_ALLOWED = 0;
const API_S = 31;

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = async () => {
  try {
    const ctx = app();
    if (Build_VERSION.SDK_INT < API_S) return true;
    using raw = systemService(APP_OPS_SERVICE);
    if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using ops = new AppOpsManager(raw.as("android.app.AppOpsManager"));
    return ops.checkOpNoThrow(OPSTR_SCHEDULE_EXACT_ALARM, Process.myUid(), ctx.getPackageName() ?? "") === MODE_ALLOWED;
  } catch (e) {
    throw javaError(e);
  }
};

export const scheduleExact: typeof Contract.scheduleExact = async (notice, epochMs) => {
  checkNotice(notice);
  if (notice.ongoing === true || notice.progress !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "an alarm does not post an ongoing or progress notice");
  const triggerAt = checkAlarmTime(epochMs);
  if (!(await canScheduleExactAlarms())) throw new PlatformError("PERMISSION_DENIED", "SCHEDULE_EXACT_ALARM is not granted");
  const icon = notice.icon === undefined ? null : await iconBytes(notice.icon);
  const rawApp = application();
  try {
    {
      using rawNm = systemService(NOTIFICATION_SERVICE);
      if (rawNm === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
      using nm = new NotificationManager(rawNm.as("android.app.NotificationManager"));
      if (!nm.areNotificationsEnabled()) throw new PlatformError("PERMISSION_DENIED", "the user has not allowed notifications: ask with requestPermission() of @lapisui/notifications");
      if (notice.channelId === undefined) {
        using ch = NotificationChannel.create(DEFAULT_CHANNEL.id, DEFAULT_CHANNEL.name, IMPORTANCE[DEFAULT_CHANNEL.importance]);
        await nm.createNotificationChannel(ch);
      }
      const channelId = notice.channelId ?? DEFAULT_CHANNEL.id;
      requireChannel(await nm.getNotificationChannel(channelId), channelId);
    }
    using rawAm = systemService(ALARM_SERVICE);
    if (rawAm === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using am = new AlarmManager(rawAm.as("android.app.AlarmManager"));
    await LapisReceiver.setNoticeIcon(rawApp, notice.id, icon);
    await LapisReceiver.saveAlarm(rawApp, notice.id, triggerAt, notice.title, notice.body ?? null, notice.channelId ?? null, (notice.actions ?? []).map(encodeActionRow));
    using pi = LapisReceiver.alarmPendingIntent(rawApp, notice.id, false);
    if (pi === null) throw new PlatformError("INTERNAL", "failed to create alarm PendingIntent");
    try {
      await am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
    } catch (e) {
      try { await LapisReceiver.removeAlarm(rawApp, notice.id); } catch { /* what stopped the alarm is what the caller hears */ }
      throw e;
    }
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
};

export const cancelExact: typeof Contract.cancelExact = async id => {
  if (id === "") throw new PlatformError("UNSUPPORTED_OPTION", "an alarm id is required");
  const rawApp = application();
  try {
    await LapisReceiver.removeAlarm(rawApp, id);
    using rawAm = systemService(ALARM_SERVICE);
    if (rawAm === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using am = new AlarmManager(rawAm.as("android.app.AlarmManager"));
    using pi = LapisReceiver.alarmPendingIntent(rawApp, id, true);
    if (pi !== null) {
      await am.cancel(pi);
      pi.cancel();
    }
  } catch (e) {
    throw javaError(e);
  }
};
