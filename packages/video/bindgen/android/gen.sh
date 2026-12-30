#!/usr/bin/env bash
# Only the picture output. The player controls use @lapisui/audio's bindings.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module video_android ${1:+--dest "$1"} \
  --require jvmClasses=lith/lapis/LapisFrames \
  --require permissions=android.permission.INTERNET \
  --classes 'lith/lapis/LapisVideo lith/lapis/LapisVideo$SizeCallback lith/lapis/LapisAudio lith/lapis/LapisAudio$OpenCallback' -- \
  --roots LapisVideo --members LapisVideo=temporary,open,texture,watchSize,setRate
