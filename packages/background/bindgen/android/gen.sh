#!/usr/bin/env bash
# Regenerate the JobScheduler binding and its manifest requirements.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module background_android ${1:+--dest "$1"} \
  --require permissions=android.permission.RECEIVE_BOOT_COMPLETED,android.permission.ACCESS_NETWORK_STATE \
  --require 'components=service:lith.lapis.LapisJobService:permission=android.permission.BIND_JOB_SERVICE;process=:task;exported=true;backgroundTasks=true,receiver:lith.lapis.LapisJobService$Boot:exported=false;action=android.intent.action.BOOT_COMPLETED' \
  --classes 'lith/lapis/LapisJobService lith/lapis/LapisJobService$StopListener' -- \
  --roots LapisJobService --members LapisJobService=schedule,cancel,begin
