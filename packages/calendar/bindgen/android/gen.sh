#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/calendar (module calendar_android):
# Zero-permission ACTION_INSERT handoff to the system calendar editor.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module calendar_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext android/content/Context android/content/Intent android/net/Uri' -- \
  --roots LapisContext,Context,Intent,Uri \
  --members Context=startActivity \
  --members Intent='<init>,addFlags,putExtra' \
  --members Uri=parse \
  --members '@Intent=addFlags,init,initStringUri,putExtraStringLong,putExtraStringString'
