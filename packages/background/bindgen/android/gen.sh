#!/usr/bin/env bash
# Regenerate the JobScheduler binding.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module background_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisJobService lith/lapis/LapisJobService$StopListener' -- \
  --roots LapisJobService --members LapisJobService=schedule,cancel,begin
