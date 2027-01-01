#!/bin/sh
# From the package directory on macOS, run sh bindgen/darwin/gen-swift.sh.
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
target=arm64-apple-macosx14.0
for module in AppKit UniformTypeIdentifiers; do
  xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name "$module" \
    -target "$target" -sdk "$(xcrun --show-sdk-path)" -o "$work/$module.swiftinterface"
done
# The SDK omits the inherited main actor on NSApplication and NSOpenPanel.
"$lith" bindgen swift "$work/AppKit.swiftinterface" --module AppKit --platform macos --no-batch \
  --import "UniformTypeIdentifiers=$work/UniformTypeIdentifiers.swiftinterface" \
  --main NSApplication --main NSWindow --main NSOpenPanel --main NSSavePanel \
  --init NSOpenPanel --init NSSavePanel --members-file bindgen/darwin/picker.members \
  --package -o . --swift-out src/gen/swift --roots NSApplication,NSOpenPanel,NSSavePanel,UTType

source=bindgen/darwin/PanelCancellation.swift
xcrun swiftc -target "$target" -swift-version 5 -module-name PanelCancellation -parse-as-library \
  -enable-library-evolution -emit-module -emit-module-path "$work/PanelCancellation.swiftmodule" \
  -emit-module-interface-path "$work/PanelCancellation.swiftinterface" "$source"
"$lith" bindgen swift "$work/PanelCancellation.swiftinterface" --module PanelCancellation --platform macos --no-batch \
  --swift-source "$source" --import "AppKit=$work/AppKit.swiftinterface" --members NSSavePanel=cancel \
  --package --name macos-PanelCancellation.gen.ts -o . --swift-out src/gen/swift --roots NSSavePanel
