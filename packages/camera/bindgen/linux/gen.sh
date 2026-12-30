#!/usr/bin/env bash
# Regenerates src/gen/linux.{gen,dbus.gen}.ts of @lapisui/camera and their row in lith-native.json from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module camera --no-batch \
  --roots Camera,Request \
  --members-file "$here/camera.members" \
  "$here/org.freedesktop.portal.Camera.xml" "$here/org.freedesktop.portal.Request.xml"
