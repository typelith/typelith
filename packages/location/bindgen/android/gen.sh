#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/location (module location_android): LocationManager (Context.getSystemService
# --cast), woven multi-method LocationListener, Location, Looper.getMainLooper, and LapisHost.requestRuntimePermissions.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module location_android ${1:+--dest "$1"} \
  --require permissions=android.permission.ACCESS_FINE_LOCATION,android.permission.ACCESS_COARSE_LOCATION \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback android/content/Context android/location/LocationManager android/location/Location android/location/LocationListener android/os/Looper' -- \
  --roots LapisContext,LapisHost,Context,LocationManager,Location,LocationListener,Looper \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members Context='getSystemService,checkSelfPermission' \
  --members LocationManager='isLocationEnabled,isProviderEnabled,getLastKnownLocation,requestLocationUpdates,removeUpdates,GPS_PROVIDER,NETWORK_PROVIDER,PASSIVE_PROVIDER' \
  --members Location='getLatitude,getLongitude,getAccuracy,getTime' \
  --members Looper=getMainLooper \
  --cast Context.getSystemService=android.location.LocationManager \
  --weave 'android/location/LocationListener#onLocationChanged' \
  --members '@LocationListener=-' \
  --members '@LocationManager=getLastKnownLocation,isProviderEnabled,removeUpdates,requestLocationUpdatesStringLongFloatLocationListenerLooper'
