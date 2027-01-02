#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/bluetooth over `jni` of `lith:ffi`:
# Framework BluetoothManager / BluetoothAdapter / BluetoothLeScanner / BluetoothGatt (no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/bluetooth/BluetoothManager android/bluetooth/BluetoothAdapter android/bluetooth/BluetoothDevice android/bluetooth/BluetoothGatt android/bluetooth/BluetoothGattService android/bluetooth/BluetoothGattCharacteristic android/bluetooth/BluetoothProfile android/bluetooth/le/BluetoothLeScanner android/bluetooth/le/ScanFilter android/bluetooth/le/ScanFilter$Builder android/bluetooth/le/ScanSettings android/bluetooth/le/ScanSettings$Builder android/bluetooth/le/ScanResult android/bluetooth/le/ScanRecord android/os/ParcelUuid android/os/Build$VERSION java/util/ArrayList java/util/AbstractList java/util/AbstractCollection java/util/List java/util/Collection java/util/UUID' -- \
  --roots 'BluetoothManager,BluetoothAdapter,BluetoothDevice,BluetoothGatt,BluetoothGattService,BluetoothGattCharacteristic,BluetoothProfile,BluetoothLeScanner,ScanFilter,ScanFilter$Builder,ScanSettings,ScanSettings$Builder,ScanResult,ScanRecord,ParcelUuid,Build$VERSION,ArrayList,UUID' \
  --members BluetoothManager=getAdapter \
  --members 'BluetoothAdapter=isEnabled,getBluetoothLeScanner,getRemoteDevice(Ljava/lang/String;)Landroid/bluetooth/BluetoothDevice;' \
  --members 'BluetoothDevice=getName,getAddress,connectGatt(Landroid/content/Context;ZLandroid/bluetooth/BluetoothGattCallback;I)Landroid/bluetooth/BluetoothGatt;,TRANSPORT_LE' \
  --members 'BluetoothGatt=GATT_SUCCESS,discoverServices,getService,readCharacteristic,writeCharacteristic(Landroid/bluetooth/BluetoothGattCharacteristic;)Z,disconnect,close' \
  --members BluetoothGattService=getCharacteristic \
  --members 'BluetoothGattCharacteristic=WRITE_TYPE_DEFAULT,getValue,setValue([B)Z' \
  --members BluetoothProfile=STATE_CONNECTED,STATE_DISCONNECTED \
  --members 'BluetoothLeScanner=startScan(Ljava/util/List;Landroid/bluetooth/le/ScanSettings;Landroid/bluetooth/le/ScanCallback;)V,stopScan(Landroid/bluetooth/le/ScanCallback;)V' \
  --members ScanFilter=- \
  --members 'ScanFilter$Builder=<init>()V,setServiceUuid(Landroid/os/ParcelUuid;)Landroid/bluetooth/le/ScanFilter$Builder;,build' \
  --members ScanSettings=SCAN_MODE_LOW_LATENCY \
  --members 'ScanSettings$Builder=<init>()V,setScanMode,build' \
  --members ScanResult=getDevice,getScanRecord \
  --members ScanRecord=getDeviceName \
  --members ParcelUuid=fromString \
  --members 'Build$VERSION'=SDK_INT \
  --members 'ArrayList=<init>()V,add(Ljava/lang/Object;)Z' \
  --members AbstractList=- --members AbstractCollection=- --members List=- --members Collection=- \
  --members UUID=fromString \
  --pool 'BluetoothLeScanner=startScan(Ljava/util/List;Landroid/bluetooth/le/ScanSettings;Landroid/bluetooth/le/ScanCallback;)V,stopScan(Landroid/bluetooth/le/ScanCallback;)V' \
  --pool 'BluetoothDevice=connectGatt(Landroid/content/Context;ZLandroid/bluetooth/BluetoothGattCallback;I)Landroid/bluetooth/BluetoothGatt;' \
  --pool 'BluetoothGatt=discoverServices,disconnect,close'
