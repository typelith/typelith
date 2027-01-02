#!/usr/bin/env bash
# Regenerates src/gen/android-background.gen.ts of @lapisui/location/background over `jni` of `lith:ffi`:
# ACCESS_BACKGROUND_LOCATION flow, addProximityAlert geofencing via LapisReceiver.
# Isolated in its own module so apps importing only @lapisui/location do not pull ACCESS_BACKGROUND_LOCATION into their manifest.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-background.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-background ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisReceiver lith/lapis/LapisReceiver$CrossingListener' -- \
  --roots 'LapisReceiver,LapisReceiver$CrossingListener' \
  --members LapisReceiver=addCrossingListener,removeCrossingListener,pendingCrossings,ackCrossing,addGeofence,removeGeofence \
  --members 'LapisReceiver$CrossingListener=onCrossing'
