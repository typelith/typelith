#!/usr/bin/env bash
# Regenerates test-support/src/gen over `jni` of `lith:ffi`: android.util.Log, shared by the capability packages' e2e programs
# (the program's stdout never reaches an Android shell; `adb logcat -s LithE2E:I` does), and android.os.Handler,
# whose Runnable is a callback that comes at a time the test chooses. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
bash "$here/../bindgen/gen-module.sh" --ffi --pkg "$here" ${1:+--dest "$1"} \
  --classes 'android/util/Log' -- --roots Log --members 'Log=i(Ljava/lang/String;Ljava/lang/String;)I'
exec bash "$here/../bindgen/gen-module.sh" --ffi --pkg "$here" --name handler ${1:+--dest "$1"} \
  --classes 'android/os/Handler android/os/Looper java/lang/Runnable' -- \
  --roots Handler,Looper,Runnable \
  --members 'Handler=<init>(Landroid/os/Looper;)V,postDelayed(Ljava/lang/Runnable;J)Z' \
  --members Looper=getMainLooper
