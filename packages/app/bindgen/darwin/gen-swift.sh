#!/bin/sh
# From the package directory on macOS. The module keeps the opaque Foundation tokens on the Swift side.
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source=bindgen/darwin/AppServices.swift
xcrun swiftc -target arm64-apple-macosx14.0 -swift-version 5 -parse-as-library -enable-library-evolution \
  -module-name LapisAppServices -emit-module -o "$work/LapisAppServices.swiftmodule" \
  -emit-module-interface-path "$work/LapisAppServices.swiftinterface" "$source"
"$lith" bindgen swift "$work/LapisAppServices.swiftinterface" --platform macos --module LapisAppServices \
  --swift-source "$source" --members-file bindgen/darwin/app.members --no-batch --package -o . \
  --swift-out src/gen/swift --roots Application,LocaleObserver,Completion,LoginItem,Desktop,LaunchObserver
