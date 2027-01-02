#!/usr/bin/env bash
# Regenerates src/gen/linux.gen.ts of @lapisui/keychain from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" \
  --roots Service,Collection,Item,Prompt,Session,DBus \
  --members-file "$here/secrets.members" \
  "$here/org.freedesktop.secrets.xml"
