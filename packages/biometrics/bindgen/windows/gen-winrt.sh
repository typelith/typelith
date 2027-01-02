#!/usr/bin/env bash
# Regenerates src/gen/windows.gen.ts from Windows WinMetadata.
# Usage: gen-winrt.sh [<WinMetadata directory>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
meta=${1:-C:/Windows/System32/WinMetadata}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$meta/Windows.Security.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots UserConsentVerifier \
  --members UserConsentVerifier=checkAvailabilityAsync,requestVerificationAsync \
  --name windows.gen.ts -o "$pkg/src/gen"
