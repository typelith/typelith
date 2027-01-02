#!/bin/sh
# Regenerates packages/app/src/gen/macos.gen.ts from AppKit, ServiceManagement and StoreKit Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc AppKit --ffi --platform macos \
  --roots NSBundle,NSFileManager,NSURL,NSLocale,NSTimeZone,NSDateFormatter,NSProcessInfo,NSNotificationCenter,NSMutableArray,NSApplication,NSDockTile,NSWorkspace,NSAlert,NSButton,NSWindow,SMAppService,SKStoreReviewController \
  --main NSApplication --main NSDockTile --main NSWorkspace --main NSAlert --main NSButton --main NSWindow --main SKStoreReviewController \
  --members NSBundle=mainBundle,bundleIdentifier,bundleURL,appStoreReceiptURL \
  --members NSFileManager=defaultManager,temporaryDirectory,URLForDirectoryInDomainAppropriateForURLCreateError \
  --members NSURL=path,pathExtension,fileURLWithPath \
  --members NSLocale=autoupdatingCurrentLocale,localeWithLocaleIdentifier,localeIdentifier,objectForKey \
  --members NSTimeZone=localTimeZone,name \
  --members NSDateFormatter=dateFormatFromTemplateOptionsLocale \
  --members NSProcessInfo=processInfo,beginActivityWithOptionsReason,endActivity \
  --members NSNotificationCenter=defaultCenter,postNotificationNameObject \
  --members NSMutableArray=init \
  --members NSApplication=sharedApplication,dockTile,mainWindow,keyWindow,windows \
  --members NSDockTile=badgeLabel \
  --members NSWorkspace=sharedWorkspace,activateFileViewerSelectingURLs \
  --members NSAlert=init,messageText,addButtonWithTitle,beginSheetModalForWindowCompletionHandler,runModal \
  --members NSButton=keyEquivalent \
  --members NSWindow=canBecomeMainWindow \
  --members SMAppService=mainAppService,status,registerAndReturnError,unregisterWithCompletionHandler \
  --members SKStoreReviewController=requestReview \
  --package -o "${1:-$pkg}" --name macos.gen.ts \
  -- -include AppKit/AppKit.h -include ServiceManagement/ServiceManagement.h -include StoreKit/SKStoreReviewController.h
