#!/bin/sh
# Regenerates packages/speech/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from the
# package directory: sh bindgen/darwin/gen-swift.sh (needs swift-synthesize-interface, in the command line tools).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name AVFAudio \
  -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/AVFAudio.swiftinterface"
"$lith" bindgen swift "$work/AVFAudio.swiftinterface" --platform macos --module AVFAudio \
  --implement AVSpeechSynthesizerDelegate=didFinish,didCancel --init AVSpeechSynthesizer --no-batch --package -o . --members-file bindgen/darwin/speech.members --swift-out src/gen/swift \
  --roots AVSpeechSynthesizer,AVSpeechUtterance,AVSpeechSynthesisVoice,Lith_AVSpeechSynthesizerDelegate
