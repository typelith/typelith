#!/bin/sh
# Run from packages/device on a Mac with the command line tools.
set -eu
lith=${LITH:-lith}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
target=arm64-apple-macosx14.0

bind() {
  module=$1
  roots=$2
  shift 2
  "$lith" bindgen swift "$work/$module.swiftinterface" --module "$module" --platform macos \
    --package --name "macos-$module.gen.ts" -o . --no-batch --swift-out src/gen/swift \
    --members-file "bindgen/darwin/$module.members" --roots "$roots" "$@"
}

xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name Foundation \
  -target "$target" -sdk "$(xcrun --show-sdk-path)" -o "$work/Foundation.swiftinterface"
bind Foundation ProcessInfo

# Project the public interfaces of the two observers from the same sources the driver compiles.
observer() {
  xcrun swiftc -target "$target" -swift-version 5 -module-name "$1" -parse-as-library \
    -enable-library-evolution -emit-module -emit-module-path "$work/$1.swiftmodule" \
    -emit-module-interface-path "$work/$1.swiftinterface" "$3"
  bind "$1" "$2" --swift-source "$3"
}
observer DevicePower PowerUpdates src/host/power/DevicePower.swift
observer DeviceNetwork PathUpdates src/host/network/DeviceNetwork.swift
