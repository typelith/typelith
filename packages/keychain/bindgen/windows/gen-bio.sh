#!/usr/bin/env bash
# Regenerates src/gen/windows-bio.gen.ts from Windows WinMetadata.
# Usage: gen-bio.sh [<WinMetadata directory>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
meta=${1:-C:/Windows/System32/WinMetadata}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$meta/Windows.Security.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots UserConsentVerifier,KeyCredentialManager \
  --members UserConsentVerifier=checkAvailabilityAsync,requestVerificationAsync \
  --members KeyCredentialManager=isSupportedAsync \
  --name windows-bio.gen.ts -o "$pkg/src/gen"
