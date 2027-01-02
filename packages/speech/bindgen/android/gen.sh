#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/speech over `jni` of `lith:ffi`:
# Zero-permission framework TextToSpeech (voices / speak) without handwritten Java.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/Intent android/content/pm/PackageManager android/speech/tts/TextToSpeech android/speech/tts/TextToSpeech$Engine android/speech/tts/TextToSpeech$OnInitListener android/speech/tts/Voice java/util/Locale java/util/List java/util/Set java/util/Iterator' -- \
  --roots 'Context,Intent,PackageManager,TextToSpeech,TextToSpeech$Engine,TextToSpeech$OnInitListener,Voice,Locale,List,Set,Iterator' \
  --members Context=getPackageManager \
  --members 'Intent=<init>(Ljava/lang/String;)V' \
  --members 'PackageManager=queryIntentServices(Landroid/content/Intent;I)Ljava/util/List;' \
  --members 'TextToSpeech=<init>(Landroid/content/Context;Landroid/speech/tts/TextToSpeech$OnInitListener;)V,SUCCESS,LANG_AVAILABLE,QUEUE_ADD,getVoices,setVoice,setLanguage,setOnUtteranceProgressListener,speak(Ljava/lang/CharSequence;ILandroid/os/Bundle;Ljava/lang/String;)I,stop,shutdown' \
  --members 'TextToSpeech$Engine'=INTENT_ACTION_TTS_SERVICE \
  --members 'TextToSpeech$OnInitListener'=onInit \
  --members Voice=getName,getLocale \
  --members Locale=toLanguageTag,forLanguageTag \
  --members List=isEmpty \
  --members Set=iterator \
  --members Iterator=hasNext,next \
  --pool 'TextToSpeech=getVoices,speak(Ljava/lang/CharSequence;ILandroid/os/Bundle;Ljava/lang/String;)I,stop,shutdown'
