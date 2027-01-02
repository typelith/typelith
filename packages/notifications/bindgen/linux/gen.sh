#!/usr/bin/env bash
# Regenerates src/gen/linux.gen.ts of @lapisui/notifications from the description beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" \
  --roots Notifications \
  --members-file "$here/notifications.members" \
  "$here/org.freedesktop.Notifications.xml"
