#!/usr/bin/env bash
# Regenerates src/gen/linux.{gen,dbus.gen}.ts of @lapisui/sensors and their row in lith-native.json from the descriptions beside this file.
# Usage: gen.sh [<directory to write to instead of the package>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
node "$pkg/../../tools/platform-env/linux-bindgen.mjs" "${1:-$pkg}" --module sensors --no-batch \
  --roots SensorProxy,Properties \
  --members-file "$here/sensors.members" \
  "$here/net.hadess.SensorProxy.xml" "$here/org.freedesktop.DBus.Properties.xml"
