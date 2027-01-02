#!/usr/bin/env bash
# Regenerates src/gen/android-alarm.gen.ts of @lapisui/notifications/alarm over `jni` of `lith:ffi`:
# AlarmManager.setExactAndAllowWhileIdle / cancel, AppOpsManager.checkOpNoThrow (SCHEDULE_EXACT_ALARM),
# NotificationManager/NotificationChannel checks, and LapisReceiver alarm persistence.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-alarm.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-alarm ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisReceiver android/content/Context android/app/AlarmManager android/app/AppOpsManager android/app/NotificationManager android/app/NotificationChannel android/app/PendingIntent android/os/Process android/os/Build$VERSION' -- \
  --roots 'LapisReceiver,Context,AlarmManager,AppOpsManager,NotificationManager,NotificationChannel,PendingIntent,Process,Build$VERSION' \
  --members LapisReceiver=alarmPendingIntent,saveAlarm,removeAlarm,setNoticeIcon \
  --members Context=getPackageName \
  --members 'AlarmManager=setExactAndAllowWhileIdle,cancel(Landroid/app/PendingIntent;)V,RTC_WAKEUP' \
  --members 'AppOpsManager=checkOpNoThrow(Ljava/lang/String;ILjava/lang/String;)I' \
  --members NotificationManager=areNotificationsEnabled,createNotificationChannel,getNotificationChannel \
  --members 'NotificationChannel=<init>(Ljava/lang/String;Ljava/lang/CharSequence;I)V,getImportance' \
  --members PendingIntent=cancel \
  --members Process=myUid \
  --members 'Build$VERSION'=SDK_INT \
  --pool 'LapisReceiver=saveAlarm,removeAlarm,setNoticeIcon' \
  --pool 'NotificationManager=createNotificationChannel,getNotificationChannel' \
  --pool 'AlarmManager=setExactAndAllowWhileIdle,cancel(Landroid/app/PendingIntent;)V'
