#!/bin/sh
# Regenerates packages/bluetooth/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from the
# package directory: sh bindgen/darwin/gen-swift.sh (needs swift-synthesize-interface, in the command line tools).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name CoreBluetooth \
  -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/CoreBluetooth.swiftinterface"
"$lith" bindgen swift "$work/CoreBluetooth.swiftinterface" --platform macos --module CoreBluetooth --no-batch \
  --main CBCentralManager --init CBCentralManager \
  --implement CBCentralManagerDelegate=centralManagerDidUpdateState,didDiscover,didConnect,didFailToConnect,didDisconnectPeripheral \
  --implement CBPeripheralDelegate=didDiscoverServices,didDiscoverCharacteristicsFor,didUpdateValueFor,didWriteValueFor \
  --package -o . --members-file bindgen/darwin/bluetooth.members --swift-out src/gen/swift \
  --roots CBCentralManager,CBPeripheral,CBService,CBCharacteristic,CBUUID,Lith_CBCentralManagerDelegate,Lith_CBPeripheralDelegate
