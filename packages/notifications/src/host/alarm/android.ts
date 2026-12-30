// Android alarms (@lapisui/notifications/alarm, isolated module notifications_alarm_android):
//   canScheduleExactAlarms  SCHEDULE_EXACT_ALARM app-op (API 31+ special app access; always true below)
//   scheduleExact           verifies SCHEDULE_EXACT_ALARM and that notifications are allowed (PERMISSION_DENIED if not, never downgrades), persists to LapisReceiver
//                           for cold-start delivery + BOOT_COMPLETED recovery, schedules AlarmManager.setExactAndAllowWhileIdle
//   cancelExact             removes persisted alarm + cancels matching PendingIntent on AlarmManager
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { AlarmManager, Build_VERSION, LapisReceiver, NotificationChannel, Process } from "../../gen/android-alarm.gen.js";
import { alarmApplicationContext } from "./android-bridge.js";
import { iconBytes } from "../icon.js";
import { DEFAULT_CHANNEL, IMPORTANCE, checkAlarmTime, checkNotice, encodeActionRow, requireChannel } from "../android-map.js";

const ALARM_SERVICE = "alarm"; // Context.ALARM_SERVICE
const APP_OPS_SERVICE = "appops"; // Context.APP_OPS_SERVICE
const NOTIFICATION_SERVICE = "notification";
const OPSTR_SCHEDULE_EXACT_ALARM = "android:schedule_exact_alarm";
const MODE_ALLOWED = 0;
const API_S = 31;

export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = async () => {
  const app = alarmApplicationContext();
  if (Build_VERSION.SDK_INT() < API_S) return true;
  const ops = app.getSystemServiceAsAppOpsManager(APP_OPS_SERVICE);
  if (ops === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try { return ops.checkOpNoThrow(OPSTR_SCHEDULE_EXACT_ALARM, Process.myUid(), app.getPackageName() ?? "") === MODE_ALLOWED; } finally { void ops.close(); }
};

export const scheduleExact: typeof Contract.scheduleExact = async (notice, epochMs) => {
  checkNotice(notice);
  if (notice.ongoing === true || notice.progress !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "an alarm does not post an ongoing or progress notice");
  const triggerAt = checkAlarmTime(epochMs);
  if (!(await canScheduleExactAlarms())) throw new PlatformError("PERMISSION_DENIED", "SCHEDULE_EXACT_ALARM is not granted");
  const icon = notice.icon === undefined ? undefined : await iconBytes(notice.icon);
  const app = alarmApplicationContext();
  const nm = app.getSystemServiceAsNotificationManager(NOTIFICATION_SERVICE);
  if (nm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    if (!nm.areNotificationsEnabled()) throw new PlatformError("PERMISSION_DENIED", "the user has not allowed notifications: ask with requestPermission() of @lapisui/notifications");
    if (notice.channelId === undefined) {
      const ch = NotificationChannel.init(DEFAULT_CHANNEL.id, DEFAULT_CHANNEL.name, IMPORTANCE[DEFAULT_CHANNEL.importance]);
      try { nm.createNotificationChannel(ch); } finally { void ch.close(); }
    }
    requireChannel(nm.getNotificationChannel(notice.channelId ?? DEFAULT_CHANNEL.id), notice.channelId ?? DEFAULT_CHANNEL.id);
  } finally {
    void nm.close();
  }
  const am = app.getSystemServiceAsAlarmManager(ALARM_SERVICE);
  if (am === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    LapisReceiver.setNoticeIcon(app, notice.id, icon);
    LapisReceiver.saveAlarm(app, notice.id, triggerAt, notice.title, notice.body, notice.channelId, (notice.actions ?? []).map(encodeActionRow));
    const pi = LapisReceiver.alarmPendingIntent(app, notice.id, false);
    if (pi === undefined) throw new PlatformError("INTERNAL", "failed to create alarm PendingIntent");
    try {
      am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP(), triggerAt, pi);
    } catch (e) {
      try { LapisReceiver.removeAlarm(app, notice.id); } catch { /* what stopped the alarm is what the caller hears */ }
      throw e;
    } finally {
      void pi.close();
    }
  } finally {
    void am.close();
  }
};

export const cancelExact: typeof Contract.cancelExact = async id => {
  if (id === "") throw new PlatformError("UNSUPPORTED_OPTION", "an alarm id is required");
  const app = alarmApplicationContext();
  LapisReceiver.removeAlarm(app, id);
  const am = app.getSystemServiceAsAlarmManager(ALARM_SERVICE);
  if (am === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    const pi = LapisReceiver.alarmPendingIntent(app, id, true);
    if (pi !== undefined) {
      try {
        am.cancel(pi);
        pi.cancel();
      } finally {
        void pi.close();
      }
    }
  } finally {
    void am.close();
  }
};
