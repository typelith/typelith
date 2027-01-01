#!/usr/bin/env bash
# Only the picture output. The player controls use @lapisui/audio's bindings.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module video_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisVideo lith/lapis/LapisVideo$SizeCallback lith/lapis/LapisAudio lith/lapis/LapisAudio$OpenCallback' -- \
  --jvm-class 'lith/lapis/LapisFrames' \
  --roots LapisVideo --members LapisVideo=temporary,open,texture,watchSize,setRate
