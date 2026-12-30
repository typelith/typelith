#!/usr/bin/env bash
set -euo pipefail
pkg=$(cd "$(dirname "$0")/../.." && pwd); dest=${1:-$pkg}
# Usage: gen-signing.sh [<directory to write to instead of the package>]
# Same RequestName and ReleaseName declarations as @lapisui/app, a separate binding for signing only.
"$(node "$pkg/../../tools/lib/native-lith.mjs")" bindgen dbus "$pkg/../app/bindgen/linux/instance.xml" --module keychain_signing_linux \
  --roots DBus --no-batch --name linux-signing.gen.ts -o "$dest/src/gen"
node "$pkg/../../tools/platform-env/merge-native.mjs" "$dest" "$dest/src/gen"
