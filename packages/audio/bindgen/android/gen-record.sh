#!/usr/bin/env bash
# Regenerates src/gen/android-record.gen.ts of @lapisui/audio/record over `jni` of `lith:ffi`:
# Isolated RECORD_AUDIO permission + framework MediaRecorder (no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-record.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-record ${1:+--dest "$1"} \
  --classes 'android/media/MediaRecorder android/media/MediaRecorder$AudioSource android/media/MediaRecorder$OutputFormat android/media/MediaRecorder$AudioEncoder android/content/Context java/io/File' -- \
  --roots 'MediaRecorder,MediaRecorder$AudioSource,MediaRecorder$OutputFormat,MediaRecorder$AudioEncoder,Context,File' \
  --members 'MediaRecorder=<init>()V,setAudioSource,setOutputFormat,setAudioEncoder,setAudioSamplingRate,setAudioEncodingBitRate,setOutputFile(Ljava/lang/String;)V,prepare,start,stop,release' \
  --members 'MediaRecorder$AudioSource'=MIC \
  --members 'MediaRecorder$OutputFormat'=MPEG_4,THREE_GPP,OGG \
  --members 'MediaRecorder$AudioEncoder'=AAC,AMR_NB,OPUS \
  --members Context=getCacheDir \
  --members File=getPath \
  --pool 'MediaRecorder=prepare,start,stop,release'
