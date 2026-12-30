#!/usr/bin/env bash
# Regenerates src/gen/android-foreground.{gen,jni.gen}.ts of @lapisui/notifications/foreground (module notifications_foreground_android):
# the firmware's LapisService. Its own module, so only applications that import it declare the service, its types and permissions.
# connectedDevice needs one of the device permissions besides its own (Android 14); CHANGE_NETWORK_STATE is the one without a dialog.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-foreground.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module notifications_foreground_android --name android-foreground ${1:+--dest "$1"} \
  --require permissions=android.permission.POST_NOTIFICATIONS,android.permission.FOREGROUND_SERVICE,android.permission.FOREGROUND_SERVICE_DATA_SYNC,android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE,android.permission.CHANGE_NETWORK_STATE \
  --require 'components=receiver:lith.lapis.LapisReceiver:exported=false,service:lith.lapis.LapisService:exported=false;foregroundServiceType=dataSync;foregroundServiceType=connectedDevice' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisService lith/lapis/LapisService$Listener android/content/Context' -- \
  --roots LapisContext,LapisService,Context \
  --members LapisService=reserve,cancelReservation,start,update,stop \
  --members Context=getPackageName
