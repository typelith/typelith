#!/usr/bin/env bash
# Regenerates test-support/src/gen: android.util.Log as module android_testlog, shared by the capability packages' e2e programs
# (the program's stdout never reaches an Android shell; `adb logcat -s LithE2E:I` does), and android.os.Handler as module
# android_testhandler, whose Runnable is a callback that comes at a time the test chooses. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
bash "$here/../bindgen/gen-module.sh" --pkg "$here" --module android_testlog ${1:+--dest "$1"} --classes 'android/util/Log' -- --roots Log --members Log=i
exec bash "$here/../bindgen/gen-module.sh" --pkg "$here" --module android_testhandler --name handler ${1:+--dest "$1"} \
  --classes 'android/os/Handler android/os/Looper java/lang/Runnable' -- --roots Handler,Looper,Runnable --members Handler='<init>',postDelayed --members Looper=getMainLooper
