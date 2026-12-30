#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/speech (module speech_android):
# Zero-permission framework TextToSpeech (listVoices / speak) via LapisSpeech + TTS_SERVICE <queries>.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module speech_android ${1:+--dest "$1"} \
  --require queries=action:android.intent.action.TTS_SERVICE \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisSpeech lith/lapis/LapisSpeech$VoicesCallback lith/lapis/LapisSpeech$SpeakCallback android/content/Context' -- \
  --roots LapisContext,LapisSpeech,Context \
  --members LapisSpeech=listVoices,speak,stopSpeak \
  --members Context=getPackageName \
  --members '@Context=-'
