#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/notifications (module notifications_android): NotificationManager (channels,
# notify), Notification.Builder, Notification.Action.Builder, RemoteInput.Builder, PendingIntent, LapisHost.requestRuntimePermissions,
# LapisReceiver (notification interactions + PendingIntent factory).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module notifications_android ${1:+--dest "$1"} \
  --require permissions=android.permission.POST_NOTIFICATIONS \
  --require 'components=receiver:lith.lapis.LapisReceiver:exported=false' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisReceiver lith/lapis/LapisReceiver$InteractionListener android/content/Context android/app/NotificationManager android/app/NotificationChannel android/app/Notification android/app/Notification$Builder android/app/Notification$Action android/app/Notification$Action$Builder android/app/Notification$Style android/app/Notification$BigTextStyle android/app/PendingIntent android/app/RemoteInput android/app/RemoteInput$Builder android/os/Build android/os/Build$VERSION android/R android/R$drawable android/graphics/drawable/Icon' -- \
  --roots LapisContext,LapisHost,LapisReceiver,Context,NotificationManager,NotificationChannel,Notification_Builder,Notification_Action,Notification_Action_Builder,Notification_BigTextStyle,PendingIntent,RemoteInput,RemoteInput_Builder,Build_VERSION,R_drawable,Icon \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members LapisReceiver=addInteractionListener,removeInteractionListener,pendingInteractions,ackInteraction,notificationPendingIntent,requireAuthentication \
  --members Context=getSystemService,checkSelfPermission,getPackageName \
  --members NotificationManager=areNotificationsEnabled,createNotificationChannel,notify,cancel,getNotificationChannel \
  --members NotificationChannel='<init>,getImportance,getName' \
  --members Notification=getChannelId \
  --members 'Notification$Builder'='<init>,setContentTitle,setContentText,setSmallIcon,setAutoCancel,setContentIntent,setOngoing,setOnlyAlertOnce,setProgress,setStyle,addAction,build' \
  --members 'Notification$Action'=title \
  --members 'Notification$Action$Builder'='<init>,addRemoteInput,build' \
  --members 'Notification$BigTextStyle'='<init>,bigText' \
  --members PendingIntent=cancel \
  --members RemoteInput=getResultKey \
  --members 'RemoteInput$Builder'='<init>,setLabel,build' \
  --members Icon=createWithData \
  --members Build=MODEL --members 'Build$VERSION'=SDK_INT --members 'R$drawable'=ic_dialog_info --members R='<init>' \
  --cast Context.getSystemService=android.app.NotificationManager \
  --members '@Notification=-' \
  --members '@NotificationChannel=getImportance,init' \
  --members '@NotificationManager=areNotificationsEnabled,cancelStringInt,createNotificationChannel,getNotificationChannel,notify,notifyStringIntNotification' \
  --members '@Notification_Action=title' \
  --members '@Notification_BigTextStyle=bigText,init' \
  --members '@Notification_Style=-' \
  --members '@Notification_Builder=addAction,build,init,initContextString,setAutoCancel,setContentIntent,setContentText,setContentTitle,setOngoing,setOnlyAlertOnce,setProgress,setSmallIcon,setSmallIconIcon,setStyle' \
  --members '@RemoteInput=-'
