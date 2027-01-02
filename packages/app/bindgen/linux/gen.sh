#!/usr/bin/env bash
# Regenerates src/gen/linux.gen.ts of @lapisui/app from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" \
  --roots OpenURI,Settings,Properties,FileManager1,timedate1,locale1,Instance \
  --members-file "$here/app.members" \
  "$here/instance.xml" "$here/org.freedesktop.FileManager1.xml" "$here/org.freedesktop.locale1.xml" \
  "$here/org.freedesktop.portal.OpenURI.xml" \
  "$here/org.freedesktop.portal.Settings.xml" "$here/org.freedesktop.timedate1.xml"
