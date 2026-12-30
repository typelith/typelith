#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/window (module window_android):
# LapisWindow (title, FLAG_SECURE, focus / blur / resize events).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module window_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisWindow lith/lapis/LapisWindow$EventListener android/content/Context' -- \
  --roots LapisContext,LapisWindow,Context \
  --members LapisWindow=addEventListener,setTitle,setCaptureProtection \
  --members Context=getPackageName \
  --members '@Context=-' \
  --members '@LapisWindow=addEventListener,setCaptureProtection,setTitle'
