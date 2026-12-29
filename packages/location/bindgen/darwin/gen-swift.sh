#!/bin/sh
# Regenerates packages/location/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from the
# package directory: sh bindgen/darwin/gen-swift.sh (needs swift-synthesize-interface, in the command line tools).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for module in CoreLocation _LocationEssentials; do
  xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name $module \
    -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/$module.raw"
done
# the coordinate and its units are declared in a module CoreLocation re-exports: they are read as its own
{ cat "$work/CoreLocation.raw"; sed '/^import /d; /^\/\//d' "$work/_LocationEssentials.raw"; } \
  | sed 's/_LocationEssentials\./CoreLocation./g' > "$work/CoreLocation.swiftinterface"
"$lith" bindgen swift "$work/CoreLocation.swiftinterface" --platform macos --module CoreLocation --no-batch \
  --main CLLocationManager --init CLLocationManager \
  --implement CLLocationManagerDelegate=locationManagerDidChangeAuthorization,didUpdateLocations,didFailWithError \
  --package -o . --members-file bindgen/darwin/location.members --swift-out src/gen/swift \
  --roots CLLocationManager,CLLocation,Lith_CLLocationManagerDelegate
