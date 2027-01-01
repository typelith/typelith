#!/bin/sh
# On a Mac, run sh bindgen/darwin/gen-swift.sh from packages/camera to regenerate the permission bindings and manifest.
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name AVFoundation \
  -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/AVFoundation.swiftinterface"
"$lith" bindgen swift "$work/AVFoundation.swiftinterface" --platform macos --module AVFoundation --no-batch \
  --package -o . --members-file bindgen/darwin/camera.members --swift-out src/gen/swift \
  --roots AVCaptureDevice,AVMediaType,AVAuthorizationStatus
