#!/usr/bin/env bash
# Regenerates src/gen/android-foreground.gen.ts of @lapisui/notifications/foreground over `jni` of `lith:ffi`:
# the firmware's LapisService (Android instantiates Service subclasses by name).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-foreground.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-foreground ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisService lith/lapis/LapisService$Listener' -- \
  --roots 'LapisService,LapisService$Listener' \
  --members LapisService=reserve,cancelReservation,start,update,stop \
  --members 'LapisService$Listener'=onState \
  --pool LapisService=start,update
