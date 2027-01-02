#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/device over `jni` of `lith:ffi`:
# power (Context.registerReceiver/unregisterReceiver, Intent, IntentFilter, PowerManager, LapisWindow.keepScreenOn)
# and network (ConnectivityManager, Network, NetworkCapabilities). BroadcastReceiver and NetworkCallback use `extend`.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisWindow android/content/Context android/content/Intent android/content/IntentFilter android/os/PowerManager android/net/ConnectivityManager android/net/Network android/net/NetworkCapabilities' -- \
  --roots LapisWindow,Context,Intent,IntentFilter,PowerManager,ConnectivityManager,Network,NetworkCapabilities \
  --members LapisWindow=keepScreenOn \
  --members 'Context=registerReceiver(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;,unregisterReceiver' \
  --members Intent=getIntExtra,getBooleanExtra,ACTION_BATTERY_CHANGED \
  --members 'IntentFilter=<init>(Ljava/lang/String;)V' \
  --members PowerManager=getCurrentThermalStatus \
  --members 'ConnectivityManager=getActiveNetwork,getNetworkCapabilities,registerDefaultNetworkCallback(Landroid/net/ConnectivityManager$NetworkCallback;)V,unregisterNetworkCallback(Landroid/net/ConnectivityManager$NetworkCallback;)V' \
  --members Network=getNetworkHandle \
  --members NetworkCapabilities=hasCapability \
  --pool 'Context=registerReceiver(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;,unregisterReceiver' \
  --pool 'ConnectivityManager=registerDefaultNetworkCallback(Landroid/net/ConnectivityManager$NetworkCallback;)V,unregisterNetworkCallback(Landroid/net/ConnectivityManager$NetworkCallback;)V'
