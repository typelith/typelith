#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/play-billing over `jni` of `lith:ffi`:
# Context.getPackageManager and PackageManager.getPackageInfo (Play Store probe; no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/pm/PackageManager android/content/pm/PackageInfo' -- \
  --roots Context,PackageManager,PackageInfo \
  --members Context=getPackageManager \
  --members 'PackageManager=getPackageInfo(Ljava/lang/String;I)Landroid/content/pm/PackageInfo;' \
  --members PackageInfo=-
