#!/usr/bin/env bash
# Win32 imports have a fixed filename. Keep the password entry's module and DLL list intact.
set -euo pipefail
pkg=$(cd "$(dirname "$0")/../.." && pwd)
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
"$(node "$pkg/../../tools/lib/native-lith.mjs")" bindgen winmd "${LITH_WIN32_WINMD:?}" --module keychain_signing_windows \
  --roots "$(paste -sd, "$pkg/bindgen/windows/signing.roots")" -o "$w"
cp "$w/src/gen/windows.gen.ts" "$pkg/src/gen/windows-signing.gen.ts"
