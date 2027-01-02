#!/bin/sh
# Regenerates packages/notifications/src/gen/macos.gen.ts from UserNotifications' Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc UserNotifications --ffi --platform macos \
  --roots UNUserNotificationCenter,UNMutableNotificationContent,UNNotificationContent,UNNotificationRequest,UNNotificationTrigger,UNTimeIntervalNotificationTrigger,UNNotificationResponse,UNNotification,UNNotificationSettings,UNNotificationAction,UNNotificationCategory,UNNotificationSound,NSDate \
  --members UNUserNotificationCenter=currentNotificationCenter,getNotificationSettingsWithCompletionHandler,requestAuthorizationWithOptionsCompletionHandler,addNotificationRequestWithCompletionHandler,removePendingNotificationRequestsWithIdentifiers,removeDeliveredNotificationsWithIdentifiers,getNotificationCategoriesWithCompletionHandler,setNotificationCategories,delegate \
  --members UNMutableNotificationContent=init,title,body,categoryIdentifier,sound \
  --members UNNotificationContent=title,body,categoryIdentifier,sound \
  --members UNNotificationRequest=requestWithIdentifierContentTrigger,identifier,content,trigger \
  --members UNNotificationTrigger=repeats \
  --members UNTimeIntervalNotificationTrigger=triggerWithTimeIntervalRepeats,timeInterval,nextTriggerDate,repeats \
  --members UNNotificationResponse=actionIdentifier,notification \
  --members UNNotification=request \
  --members UNNotificationSettings=authorizationStatus \
  --members UNNotificationAction=actionWithIdentifierTitleOptions \
  --members UNNotificationCategory=categoryWithIdentifierActionsIntentIdentifiersOptions,identifier \
  --members UNNotificationSound=defaultSound \
  --members NSDate=timeIntervalSince1970 \
  --package -o "${1:-$pkg}" --name macos.gen.ts
