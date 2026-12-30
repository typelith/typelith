#!/usr/bin/env bash
# Regenerates src/gen/linux.{gen,dbus.gen}.ts of @lapisui/device and their row in lith-native.json from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
# The order of the descriptions is that of the classes in the output.
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module device --no-batch \
  --roots NetworkManager,Properties,Device,PowerProfiles,Inhibit,Request \
  --members-file "$here/device.members" \
  "$here/net.hadess.PowerProfiles.xml" "$here/org.freedesktop.NetworkManager.xml" \
  "$here/org.freedesktop.portal.Inhibit.xml" "$here/org.freedesktop.portal.Request.xml" \
  "$here/org.freedesktop.UPower.Device.xml"
