#!/usr/bin/env bash
# Regenerates src/gen/android-alarm.{gen,jni.gen}.ts of @lapisui/notifications/alarm (module notifications_alarm_android):
# AlarmManager.setExactAndAllowWhileIdle / cancel, AppOpsManager.checkOpNoThrow (SCHEDULE_EXACT_ALARM), LapisReceiver alarm persistence.
# Isolated in its own module so apps importing only @lapisui/notifications do not pull SCHEDULE_EXACT_ALARM into their manifest.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-alarm.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module notifications_alarm_android --name android-alarm ${1:+--dest "$1"} \
  --require permissions=android.permission.SCHEDULE_EXACT_ALARM,android.permission.RECEIVE_BOOT_COMPLETED,android.permission.POST_NOTIFICATIONS \
  --require 'components=receiver:lith.lapis.LapisReceiver:exported=false;action=android.intent.action.BOOT_COMPLETED;action=android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisReceiver android/content/Context android/app/AlarmManager android/app/AppOpsManager android/app/NotificationManager android/app/NotificationChannel android/app/PendingIntent android/os/Process android/os/Build android/os/Build$VERSION' -- \
  --roots LapisContext,LapisReceiver,Context,AlarmManager,AppOpsManager,NotificationManager,NotificationChannel,PendingIntent,Process,Build_VERSION \
  --members LapisReceiver=alarmPendingIntent,saveAlarm,removeAlarm,setNoticeIcon \
  --members Context=getSystemService,getPackageName \
  --members AlarmManager=setExactAndAllowWhileIdle,cancel,RTC_WAKEUP \
  --members AppOpsManager=checkOpNoThrow \
  --members NotificationManager=areNotificationsEnabled,createNotificationChannel,getNotificationChannel \
  --members NotificationChannel='<init>,getImportance' \
  --members PendingIntent=cancel \
  --members Process=myUid --members Build=MODEL --members 'Build$VERSION'=SDK_INT \
  --cast Context.getSystemService=android.app.AlarmManager,android.app.AppOpsManager,android.app.NotificationManager
