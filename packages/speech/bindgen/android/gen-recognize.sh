#!/usr/bin/env bash
# Regenerates src/gen/android-recognize.{gen,jni.gen}.ts of @lapisui/speech/recognize (module speech_recognize_android):
# Isolated module for RECORD_AUDIO, RecognitionService <queries>, and strict on-device/cloud SpeechRecognizer.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-recognize.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module speech_recognize_android --name android-recognize ${1:+--dest "$1"} \
  --require permissions=android.permission.RECORD_AUDIO \
  --require queries=action:android.speech.RecognitionService \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisSpeech lith/lapis/LapisSpeech$RecognizeListener android/content/Context' -- \
  --roots LapisContext,LapisHost,LapisSpeech,Context \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members LapisSpeech=isRecognitionAvailable,isOnDeviceRecognitionAvailable,startRecognition,stopRecognition \
  --members Context=checkSelfPermission
