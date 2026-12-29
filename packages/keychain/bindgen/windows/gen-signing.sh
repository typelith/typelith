#!/usr/bin/env bash
# Win32 imports have a fixed filename. Keep the password entry's module and DLL list intact.
set -euo pipefail
pkg=$(cd "$(dirname "$0")/../.." && pwd)
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
"$(node "$pkg/../../tools/lib/native-lith.mjs")" bindgen winmd "${LITH_WIN32_WINMD:?}" --module keychain_signing_windows \
  --roots "$(paste -sd, "$pkg/bindgen/windows/signing.roots")" -o "$w"
cp "$w/src/gen/windows.gen.ts" "$pkg/src/gen/windows-signing.gen.ts"
node -e '
const fs = require("fs"), [,dst,src] = process.argv, doc = JSON.parse(fs.readFileSync(dst));
doc.modules["src/gen/windows-signing.gen.ts"] = JSON.parse(fs.readFileSync(src)).modules["src/gen/windows.gen.ts"];
doc.modules = Object.fromEntries(Object.keys(doc.modules).sort().map(key => [key,doc.modules[key]]));
fs.writeFileSync(dst, JSON.stringify(doc, null, 2) + "\n");' "$pkg/lith-native.json" "$w/lith-native.json"
