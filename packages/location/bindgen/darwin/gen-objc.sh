#!/bin/sh
# Regenerates packages/location/src/gen/macos.gen.ts from CoreLocation's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc CoreLocation --ffi --platform macos \
  --roots CLLocationManager,CLLocation,CLLocationManagerDelegate,NSDate \
  --main CLLocationManager \
  --members CLLocationManager=init,authorizationStatus,accuracyAuthorization,delegate,desiredAccuracy,requestWhenInUseAuthorization,requestLocation,startUpdatingLocation,stopUpdatingLocation \
  --members CLLocation=coordinate,horizontalAccuracy,timestamp \
  --members CLLocationManagerDelegate=locationManagerDidChangeAuthorization,locationManagerDidUpdateLocations,locationManagerDidFailWithError \
  --members NSDate=timeIntervalSince1970 \
  --package -o "${1:-$pkg}" --name macos.gen.ts
