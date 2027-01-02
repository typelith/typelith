#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/calendar over `jni` of `lith:ffi`:
# Zero-permission ACTION_INSERT handoff to the system calendar editor.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/Intent android/net/Uri' -- \
  --roots Context,Intent,Uri \
  --members 'Context=startActivity(Landroid/content/Intent;)V' \
  --members 'Intent=<init>(Ljava/lang/String;Landroid/net/Uri;)V,addFlags,putExtra(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;,putExtra(Ljava/lang/String;J)Landroid/content/Intent;,ACTION_INSERT,FLAG_ACTIVITY_NEW_TASK' \
  --members Uri=parse
