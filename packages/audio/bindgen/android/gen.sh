#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/audio main entry (module audio_android):
# 0 microphone permissions! MediaPlayer + AudioManager focus coordinator + framework MediaSession.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module audio_android ${1:+--dest "$1"} \
  --require permissions=android.permission.INTERNET \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisAudio lith/lapis/LapisAudio$OpenCallback lith/lapis/LapisAudio$OpCallback lith/lapis/LapisAudio$StatusCallback lith/lapis/LapisAudio$TrackCallback lith/lapis/LapisAudio$CommandCallback android/content/Context' -- \
  --roots LapisContext,LapisAudio,Context \
  --members LapisAudio=openAudioPlayer,setNext,progress,play,pause,seek,playerStatus,watchPlayer,watchTracks,watchCommands,unwatchPlayer,setNowPlaying,closePlayer \
  --members Context=getCacheDir
