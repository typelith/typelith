#!/bin/sh
# Regenerates packages/biometrics/src/gen/macos.gen.ts from LocalAuthentication's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc LocalAuthentication --ffi --platform macos \
  --roots LAContext \
  --members LAContext=init,canEvaluatePolicyError,evaluatePolicyLocalizedReasonReply,localizedCancelTitle \
  --package -o "${1:-$pkg}" --name macos.gen.ts
