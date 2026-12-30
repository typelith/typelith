#!/usr/bin/env bash
# Regenerates src/gen/android-record.{gen,jni.gen}.ts of @lapisui/audio/record (module audio_record_android):
# Isolated RECORD_AUDIO permission + MediaRecorder streaming Source.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-record.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module audio_record_android --name android-record ${1:+--dest "$1"} \
  --require permissions=android.permission.RECORD_AUDIO \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisAudio lith/lapis/LapisAudio$StopRecordCallback android/content/Context' -- \
  --roots LapisContext,LapisHost,LapisAudio,Context \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members LapisAudio=startRecording,stopRecording,discardRecording,readFileChunk \
  --members Context=checkSelfPermission
