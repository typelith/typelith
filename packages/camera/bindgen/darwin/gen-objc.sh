#!/bin/sh
# Regenerates packages/camera/src/gen/macos.gen.ts from AVFoundation's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc AVFoundation --ffi --platform macos \
  --roots AVCaptureDevice \
  --members AVCaptureDevice=authorizationStatusForMediaType,requestAccessForMediaTypeCompletionHandler \
  --package -o "${1:-$pkg}" --name macos.gen.ts
