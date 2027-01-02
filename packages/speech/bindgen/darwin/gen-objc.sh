#!/bin/sh
# Regenerates packages/speech/src/gen/macos.gen.ts from AVFAudio's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc AVFAudio --ffi --platform macos \
  --roots AVSpeechSynthesizer,AVSpeechUtterance,AVSpeechSynthesisVoice,AVSpeechSynthesizerDelegate \
  --members AVSpeechSynthesizer=init,delegate,speakUtterance,stopSpeakingAtBoundary \
  --members AVSpeechUtterance=initWithString,voice \
  --members AVSpeechSynthesisVoice=speechVoices,voiceWithIdentifier,voiceWithLanguage,identifier,name,language \
  --members AVSpeechSynthesizerDelegate=speechSynthesizerDidFinishSpeechUtterance,speechSynthesizerDidCancelSpeechUtterance \
  --package -o "${1:-$pkg}" --name macos.gen.ts
