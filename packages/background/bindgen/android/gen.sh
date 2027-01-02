#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/background over `jni` of `lith:ffi` on LapisJobService.
# LapisJobService stays in firmware Java because Android instantiates the JobService and Boot receiver by name.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisJobService lith/lapis/LapisJobService$StopListener' -- \
  --roots 'LapisJobService,LapisJobService$StopListener' \
  --members LapisJobService=schedule,cancel,begin \
  --members 'LapisJobService$StopListener'=onStop \
  --pool LapisJobService=schedule,cancel
