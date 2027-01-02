#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/location over `jni` of `lith:ffi`: LocationManager,
# LocationListener (via `implement`), Location, and Looper.getMainLooper.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/location/LocationManager android/location/Location android/location/LocationListener android/os/Looper' -- \
  --roots LocationManager,Location,LocationListener,Looper \
  --members 'LocationManager=isProviderEnabled,getLastKnownLocation,requestLocationUpdates(Ljava/lang/String;JFLandroid/location/LocationListener;Landroid/os/Looper;)V,removeUpdates(Landroid/location/LocationListener;)V' \
  --members Location=getLatitude,getLongitude,getAccuracy,getTime \
  --members LocationListener=onLocationChanged,onStatusChanged,onProviderEnabled,onProviderDisabled \
  --members Looper=getMainLooper
