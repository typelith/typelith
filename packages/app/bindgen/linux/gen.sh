#!/usr/bin/env bash
# Regenerates src/gen/linux.{gen,dbus.gen}.ts of @lapisui/app and their row in lith-native.json from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
# linux.dbus-export.gen.ts has only the interfaces the application itself offers: the second run writes the two other files anew.
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module app --no-batch \
  --roots DBus,Application,Instance \
  --export-decls \
  "$here/instance.xml"
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module app --no-batch \
  --roots OpenURI,Request,Settings,Properties,FileManager1,timedate1,locale1,DBus,Application,Instance \
  --members-file "$here/app.members" \
  "$here/instance.xml" "$here/org.freedesktop.FileManager1.xml" "$here/org.freedesktop.locale1.xml" \
  "$here/org.freedesktop.portal.OpenURI.xml" "$here/org.freedesktop.portal.Request.xml" \
  "$here/org.freedesktop.portal.Settings.xml" "$here/org.freedesktop.timedate1.xml"
