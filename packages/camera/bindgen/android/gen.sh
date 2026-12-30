#!/usr/bin/env bash
# Regenerates the Android bindings of @lapisui/camera: src/gen/android.* (Camera2 through LapisCamera, with the CAMERA permission) and, for
# @lapisui/camera/scanner alone, src/gen/android-scanner.* (LapisScanner). See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module camera_android ${1:+--dest "$1"} \
  --require jvmClasses=lith/lapis/LapisFrames \
  --require permissions=android.permission.CAMERA \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisCamera lith/lapis/LapisCamera$OpenCallback lith/lapis/LapisCamera$CaptureCallback android/content/Context' -- \
  --roots LapisContext,LapisHost,LapisCamera,Context \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members Context=checkSelfPermission
bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module camera_scanner_android --name android-scanner ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisScanner lith/lapis/LapisScanner$Callback' -- \
  --roots LapisScanner \
  --members LapisScanner=scan,stop
