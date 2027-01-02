#!/bin/sh
# Regenerates packages/bluetooth/src/gen/macos.gen.ts from CoreBluetooth's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc CoreBluetooth --ffi --platform macos \
  --roots CBCentralManager,CBPeripheral,CBService,CBCharacteristic,CBUUID,NSUUID,CBCentralManagerDelegate,CBPeripheralDelegate \
  --main CBCentralManager \
  --members CBCentralManager=init,authorization,state,delegate,scanForPeripheralsWithServicesOptions,stopScan,connectPeripheralOptions,cancelPeripheralConnection \
  --members CBPeripheral=identifier,name,delegate,services,discoverServices,discoverCharacteristicsForService,readValueForCharacteristic,writeValueForCharacteristicType \
  --members CBService=UUID,characteristics \
  --members CBCharacteristic=UUID,value \
  --members CBUUID=UUIDWithString,UUIDString \
  --members NSUUID=UUIDString \
  --members CBCentralManagerDelegate=centralManagerDidUpdateState,centralManagerDidDiscoverPeripheralAdvertisementDataRSSI,centralManagerDidConnectPeripheral,centralManagerDidFailToConnectPeripheralError,centralManagerDidDisconnectPeripheralError \
  --members CBPeripheralDelegate=peripheralDidDiscoverServices,peripheralDidDiscoverCharacteristicsForServiceError,peripheralDidUpdateValueForCharacteristicError,peripheralDidWriteValueForCharacteristicError \
  --package -o "${1:-$pkg}" --name macos.gen.ts
