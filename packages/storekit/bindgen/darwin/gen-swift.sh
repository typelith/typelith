#!/bin/sh
# Regenerates packages/storekit/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from the
# package directory: sh bindgen/darwin/gen-swift.sh (StoreKit ships its own .swiftinterface in the SDK).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
interface="$(xcrun --show-sdk-path)/System/Library/Frameworks/StoreKit.framework/Modules/StoreKit.swiftmodule/arm64e-apple-macos.swiftinterface"
"$lith" bindgen swift "$interface" --platform macos --module StoreKit --no-batch --package -o . \
  --members-file bindgen/darwin/storekit.members --swift-out src/gen/swift --roots Product,Transaction,AppStore
