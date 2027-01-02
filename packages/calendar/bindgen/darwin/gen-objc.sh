#!/bin/sh
# Regenerates packages/calendar/src/gen/macos.gen.ts from EventKit's Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc EventKit --ffi --platform macos \
  --roots EKEventStore,EKEvent,NSDate \
  --members EKEventStore=init,authorizationStatusForEntityType,requestFullAccessToEventsWithCompletion,predicateForEventsWithStartDateEndDateCalendars,eventsMatchingPredicate,defaultCalendarForNewEvents,eventWithIdentifier,saveEventSpanError,removeEventSpanError \
  --members EKEvent=eventWithEventStore,eventIdentifier,title,startDate,endDate,location,calendar,hasRecurrenceRules \
  --members NSDate=dateWithTimeIntervalSince1970,timeIntervalSince1970 \
  --package -o "${1:-$pkg}" --name macos.gen.ts
