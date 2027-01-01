#!/bin/sh
# Regenerates packages/notifications/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from
# the package directory: sh bindgen/darwin/gen-swift.sh (needs swift-synthesize-interface, in the command line tools).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name UserNotifications \
  -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/UserNotifications.swiftinterface"
"$lith" bindgen swift "$work/UserNotifications.swiftinterface" --platform macos --module UserNotifications \
  --implement UNUserNotificationCenterDelegate --init UNMutableNotificationContent --members-file bindgen/darwin/notifications.members --no-batch --package -o . --swift-out src/gen/swift \
  --roots UNUserNotificationCenter,UNMutableNotificationContent,UNNotificationRequest,UNTimeIntervalNotificationTrigger,UNNotificationResponse,UNNotificationAction,UNNotificationCategory,UNNotificationCategoryOptions,UNNotificationActionOptions,UNAuthorizationOptions,UNNotificationPresentationOptions,Lith_UNUserNotificationCenterDelegate
