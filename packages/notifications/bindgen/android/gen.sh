#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/notifications over `jni` of `lith:ffi`:
# NotificationManager (channels, notify), Notification.Builder, Notification.Action.Builder, RemoteInput.Builder,
# PendingIntent, Icon, R.drawable, Build.VERSION, and LapisReceiver (interactions + PendingIntent factory).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisReceiver lith/lapis/LapisReceiver$InteractionListener android/app/NotificationManager android/app/NotificationChannel android/app/Notification android/app/Notification$Builder android/app/Notification$Action android/app/Notification$Action$Builder android/app/Notification$Style android/app/Notification$BigTextStyle android/app/PendingIntent android/app/RemoteInput android/app/RemoteInput$Builder android/os/Build$VERSION android/R$drawable android/graphics/drawable/Icon' -- \
  --roots 'LapisReceiver,LapisReceiver$InteractionListener,NotificationManager,NotificationChannel,Notification,Notification$Builder,Notification$Action,Notification$Action$Builder,Notification$BigTextStyle,PendingIntent,RemoteInput,RemoteInput$Builder,Build$VERSION,R$drawable,Icon' \
  --members LapisReceiver=addInteractionListener,removeInteractionListener,pendingInteractions,ackInteraction,notificationPendingIntent,requireAuthentication \
  --members 'LapisReceiver$InteractionListener'=onInteraction \
  --members 'NotificationManager=areNotificationsEnabled,createNotificationChannel,notify(Ljava/lang/String;ILandroid/app/Notification;)V,cancel(Ljava/lang/String;I)V,getNotificationChannel' \
  --members 'NotificationChannel=<init>(Ljava/lang/String;Ljava/lang/CharSequence;I)V,getImportance' \
  --members Notification=- \
  --members 'Notification$Builder=<init>(Landroid/content/Context;Ljava/lang/String;)V,setContentTitle,setContentText,setSmallIcon(I)Landroid/app/Notification$Builder;,setSmallIcon(Landroid/graphics/drawable/Icon;)Landroid/app/Notification$Builder;,setAutoCancel,setContentIntent,setOngoing,setOnlyAlertOnce,setProgress,setStyle,addAction(Landroid/app/Notification$Action;)Landroid/app/Notification$Builder;,build' \
  --members 'Notification$Action=-' \
  --members 'Notification$Action$Builder=<init>(ILjava/lang/CharSequence;Landroid/app/PendingIntent;)V,addRemoteInput,build' \
  --members 'Notification$Style=-' \
  --members 'Notification$BigTextStyle=<init>()V,bigText' \
  --members PendingIntent=- \
  --members RemoteInput=- \
  --members 'RemoteInput$Builder=<init>(Ljava/lang/String;)V,setLabel,build' \
  --members Icon=createWithData \
  --members 'Build$VERSION'=SDK_INT \
  --members 'R$drawable'=ic_dialog_info \
  --pool 'LapisReceiver=pendingInteractions,ackInteraction' \
  --pool 'NotificationManager=createNotificationChannel,notify(Ljava/lang/String;ILandroid/app/Notification;)V,cancel(Ljava/lang/String;I)V,getNotificationChannel'
