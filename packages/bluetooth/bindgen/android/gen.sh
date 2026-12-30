#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/bluetooth (module bluetooth_android):
# Pure framework BluetoothManager / BluetoothLeScanner / BluetoothGatt via LapisBluetooth.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module bluetooth_android ${1:+--dest "$1"} \
  --require permissions=android.permission.BLUETOOTH:maxSdkVersion=30,android.permission.BLUETOOTH_ADMIN:maxSdkVersion=30,android.permission.BLUETOOTH_SCAN:usesPermissionFlags=neverForLocation,android.permission.BLUETOOTH_CONNECT,android.permission.ACCESS_FINE_LOCATION:maxSdkVersion=30 \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisBluetooth lith/lapis/LapisBluetooth$ScanListener lith/lapis/LapisBluetooth$GattListener android/content/Context android/os/Build android/os/Build$VERSION' -- \
  --roots LapisContext,LapisHost,LapisBluetooth,Context,Build_VERSION \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members Context=checkSelfPermission \
  --members Build=MODEL --members 'Build$VERSION'=SDK_INT \
  --members '@LapisHost=requestRuntimePermissions'
