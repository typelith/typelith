#!/bin/sh
# Regenerates packages/picker/src/gen/macos.gen.ts from AppKit and UniformTypeIdentifiers Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc AppKit --ffi --platform macos \
  --roots NSApplication,NSWindow,NSSavePanel,NSOpenPanel,NSURL,UTType \
  --main NSApplication --main NSWindow --main NSSavePanel --main NSOpenPanel \
  --members NSApplication=sharedApplication,mainWindow,keyWindow,windows \
  --members NSWindow=visible,canBecomeMainWindow \
  --members NSSavePanel=savePanel,nameFieldStringValue,allowedContentTypes,runModal,beginSheetModalForWindowCompletionHandler,URL,cancel \
  --members NSOpenPanel=openPanel,canChooseDirectories,canChooseFiles,allowsMultipleSelection,URLs,allowedContentTypes,runModal,beginSheetModalForWindowCompletionHandler,cancel \
  --members NSURL=absoluteString \
  --members UTType=typeWithIdentifier,typeWithMIMETypeConformingToType,typeWithFilenameExtensionConformingToType,identifier,declared \
  --package -o "${1:-$pkg}" --name macos.gen.ts \
  -- -include UniformTypeIdentifiers/UniformTypeIdentifiers.h
