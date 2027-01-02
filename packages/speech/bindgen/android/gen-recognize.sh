#!/usr/bin/env bash
# Regenerates src/gen/android-recognize.gen.ts of @lapisui/speech/recognize over `jni` of `lith:ffi`:
# Isolated module for strict on-device/cloud SpeechRecognizer without handwritten Java.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-recognize.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-recognize ${1:+--dest "$1"} \
  --classes 'android/content/Intent android/os/Build$VERSION android/os/Bundle android/speech/RecognitionListener android/speech/RecognizerIntent android/speech/SpeechRecognizer java/util/ArrayList java/util/AbstractList java/util/AbstractCollection java/util/List java/util/Collection' -- \
  --roots 'Intent,Build$VERSION,Bundle,RecognitionListener,RecognizerIntent,SpeechRecognizer,ArrayList' \
  --members 'Intent=<init>(Ljava/lang/String;)V,putExtra(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;,putExtra(Ljava/lang/String;Z)Landroid/content/Intent;' \
  --members 'Build$VERSION'=SDK_INT \
  --members Bundle=getStringArrayList \
  --members RecognitionListener=onReadyForSpeech,onBeginningOfSpeech,onRmsChanged,onBufferReceived,onEndOfSpeech,onError,onResults,onPartialResults,onEvent \
  --members RecognizerIntent=ACTION_RECOGNIZE_SPEECH,EXTRA_LANGUAGE_MODEL,LANGUAGE_MODEL_FREE_FORM,EXTRA_PARTIAL_RESULTS,EXTRA_LANGUAGE \
  --members 'SpeechRecognizer=isRecognitionAvailable,createSpeechRecognizer(Landroid/content/Context;)Landroid/speech/SpeechRecognizer;,setRecognitionListener,startListening,stopListening,destroy,RESULTS_RECOGNITION,ERROR_NO_MATCH,ERROR_SPEECH_TIMEOUT,ERROR_INSUFFICIENT_PERMISSIONS' \
  --members 'ArrayList=isEmpty,get' \
  --members AbstractList=- --members AbstractCollection=- --members List=- --members Collection=- \
  --main 'SpeechRecognizer=createSpeechRecognizer(Landroid/content/Context;)Landroid/speech/SpeechRecognizer;,setRecognitionListener,startListening,stopListening,destroy'
