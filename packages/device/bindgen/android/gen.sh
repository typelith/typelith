#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/device (the package ships its pre-generated bindings) — module
# device_android: power (battery sticky broadcast + a woven BroadcastReceiver for ACTION_BATTERY_CHANGED, PowerManager thermal status via
# Context.getSystemService + --cast, LapisWindow's keep-screen-on flag) and network (ConnectivityManager: active network, its capabilities, a woven default-network callback). See packages/bindgen-android/bindgen/gen-module.sh.
# The permission of the network part has a row of its own in lith-native.json (src/host/network/android.ts): /power needs none.
# Usage: gen.sh [<dest dir>]  (with a dest only the two .ts files are written there: the drift check in test/android.test.mjs)
# Needs: JDK (javac, jar), LITH_ANDROID_JAR (android-29/android.jar), ANDROID_HOME (android-35 for compiling the firmware class).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module device_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisWindow android/content/Context android/content/Intent android/content/IntentFilter android/content/BroadcastReceiver android/os/PowerManager android/net/ConnectivityManager android/net/ConnectivityManager$NetworkCallback android/net/Network android/net/NetworkCapabilities' \
  -- \
  --roots LapisContext,LapisWindow,Context,Intent,IntentFilter,BroadcastReceiver,PowerManager,ConnectivityManager,ConnectivityManager_NetworkCallback,NetworkCapabilities \
  --members Context=registerReceiver,unregisterReceiver,getSystemService --members Intent=getIntExtra,getBooleanExtra,ACTION_BATTERY_CHANGED \
  --members IntentFilter='<init>' --members BroadcastReceiver='<init>' \
  --members PowerManager=getCurrentThermalStatus --members LapisWindow=keepScreenOn --members '@LapisWindow=keepScreenOn' \
  --members ConnectivityManager=getActiveNetwork,getNetworkCapabilities,registerDefaultNetworkCallback,unregisterNetworkCallback --members 'ConnectivityManager$NetworkCallback'='<init>' \
  --members Network=getNetworkHandle --members NetworkCapabilities=hasCapability \
  --cast Context.getSystemService=android.os.PowerManager,android.net.ConnectivityManager --weave BroadcastReceiver \
  --weave 'ConnectivityManager$NetworkCallback#onCapabilitiesChanged,onLost' \
  --members '@ConnectivityManager_NetworkCallback=-' \
  --members '@Context=getSystemServiceAsConnectivityManager,getSystemServiceAsPowerManager,registerReceiver,unregisterReceiver' \
  --members '@IntentFilter=initString' \
  --members '@Network=getNetworkHandle'
