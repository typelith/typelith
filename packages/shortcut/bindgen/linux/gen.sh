#!/usr/bin/env bash
# Regenerates src/gen/linux.{gen,dbus.gen}.ts of @lapisui/shortcut and their row in lith-native.json from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module shortcuts --no-batch \
  --roots GlobalShortcuts,Request,Session \
  --members-file "$here/shortcuts.members" \
  "$here/org.freedesktop.portal.GlobalShortcuts.xml" "$here/org.freedesktop.portal.Request.xml"
