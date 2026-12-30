#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/sensors (module sensors_android): the display rotation behind `orientations()`
# (WindowManager.getDefaultDisplay().getRotation()). See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module sensors_android ${1:+--dest "$1"} \
  --require permissions=android.permission.ACTIVITY_RECOGNITION \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisSensors lith/lapis/LapisSensors$StepListener android/content/Context android/view/WindowManager android/view/Display' -- \
  --roots LapisContext,LapisHost,LapisSensors,Context,WindowManager,Display \
  --members LapisHost=requestRuntimePermissions --members '@LapisHost=requestRuntimePermissions' \
  --members Context=getSystemService,checkSelfPermission --members WindowManager=getDefaultDisplay --members Display=getRotation,getWidth,getHeight \
  --cast Context.getSystemService=android.view.WindowManager
