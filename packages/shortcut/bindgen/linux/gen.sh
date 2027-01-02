#!/usr/bin/env bash
# Regenerates src/gen/linux.gen.ts of @lapisui/shortcut from the description beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" \
  --roots GlobalShortcuts,Session \
  --members-file "$here/shortcuts.members" \
  "$here/org.freedesktop.portal.GlobalShortcuts.xml"
