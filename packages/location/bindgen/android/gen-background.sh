#!/usr/bin/env bash
# Regenerates src/gen/android-background.{gen,jni.gen}.ts of @lapisui/location/background (module location_background_android):
# ACCESS_BACKGROUND_LOCATION flow, addProximityAlert geofencing via LapisReceiver.
# Isolated in its own module so apps importing only @lapisui/location do not pull ACCESS_BACKGROUND_LOCATION into their manifest.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-background.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module location_background_android --name android-background ${1:+--dest "$1"} \
  --require permissions=android.permission.ACCESS_FINE_LOCATION,android.permission.ACCESS_COARSE_LOCATION,android.permission.ACCESS_BACKGROUND_LOCATION \
  --require 'components=receiver:lith.lapis.LapisReceiver:exported=false' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisReceiver lith/lapis/LapisReceiver$CrossingListener android/content/Context' -- \
  --roots LapisContext,LapisHost,LapisReceiver,Context \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members LapisReceiver=addCrossingListener,removeCrossingListener,pendingCrossings,ackCrossing,addGeofence,removeGeofence \
  --members Context=checkSelfPermission
