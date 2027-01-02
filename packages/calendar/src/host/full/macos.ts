// macOS @lapisui/calendar/full: EventKit through `lith bindgen objc --ffi` (../../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// Only requestPermission() shows the system's dialog: every other call checks the grant first.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import { execPath } from "lith:process";
import * as EK from "../../gen/macos.gen.js";

export async function getPermission(): Promise<Contract.CalendarPermission> {
  switch (EK.EKEventStore.authorizationStatusForEntityType(EK.EKEntityTypeEvent)) {
    case EK.EKAuthorizationStatusNotDetermined: return "prompt";
    case EK.EKAuthorizationStatusFullAccess: return "granted";
    case EK.EKAuthorizationStatusWriteOnly: return "write-only";
    case EK.EKAuthorizationStatusRestricted: return "restricted";
    default: return "denied";
  }
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.CalendarPermission> {
  // the system attributes a program outside a bundle to whoever started it
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "calendar access needs an application bundle");
  using store = EK.EKEventStore.init();
  try {
    await new Promise<boolean>((resolve, reject) => {
      store.requestFullAccessToEventsWithCompletion((granted, error) => {
        if (error !== null) reject(error);
        else resolve(granted);
      });
    });
  } catch (error) {
    // a refusal may come as an error: what the user chose is the answer
    if (await getPermission() === "prompt") throw objcError(error);
  }
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

async function open(writeOnlyDoes = false): Promise<EK.EKEventStore> {
  const now = await getPermission();
  if (now !== "granted" && !(writeOnlyDoes && now === "write-only")) throw new PlatformError("PERMISSION_DENIED");
  return EK.EKEventStore.init();
}

function read(event: EK.EKEvent): Contract.CalendarEvent {
  using e = event;
  using start = e.startDate;
  using end = e.endDate;
  const location = e.location;
  return {
    id: e.eventIdentifier,
    title: e.title,
    startMs: start.timeIntervalSince1970 * 1000,
    endMs: end.timeIntervalSince1970 * 1000,
    ...(location === null || location === "" ? {} : { location }),
  };
}

/** The framework raises (and the process ends) on an end before its start. */
function ordered(startMs: number, endMs: number): void {
  if (!(Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs)) throw new PlatformError("UNSUPPORTED_OPTION", "the range ends before it starts");
}

export async function listEvents(startMs: number, endMs: number): Promise<readonly Contract.CalendarEvent[]> {
  ordered(startMs, endMs);
  using store = await open();
  using start = EK.NSDate.dateWithTimeIntervalSince1970(startMs / 1000);
  using end = EK.NSDate.dateWithTimeIntervalSince1970(endMs / 1000);
  using predicate = store.predicateForEventsWithStartDateEndDateCalendars(start, end, null);
  return store.eventsMatchingPredicate(predicate).map(read);
}
listEvents satisfies typeof Contract.listEvents;

function fill(event: EK.EKEvent, data: Contract.EventData): void {
  using start = EK.NSDate.dateWithTimeIntervalSince1970(data.startMs / 1000);
  using end = EK.NSDate.dateWithTimeIntervalSince1970(data.endMs / 1000);
  event.title = data.title;
  event.startDate = start;
  event.endDate = end;
  event.location = data.location ?? null;
}

export async function createEvent(data: Contract.EventData): Promise<Contract.CalendarEvent> {
  ordered(data.startMs, data.endMs);
  using store = await open(true);
  using calendar = store.defaultCalendarForNewEvents;
  if (calendar === null) throw new PlatformError("INTERNAL", "there is no calendar for new events");
  using event = EK.EKEvent.eventWithEventStore(store);
  fill(event, data);
  event.calendar = calendar;
  try { store.saveEventSpanError(event, EK.EKSpanThisEvent); } catch (error) { throw objcError(error); }
  return { ...data, id: event.eventIdentifier };
}
createEvent satisfies typeof Contract.createEvent;

function existing(store: EK.EKEventStore, id: string): EK.EKEvent {
  const event = store.eventWithIdentifier(id);
  if (event === null) throw new PlatformError("INTERNAL", `no event ${id}`);
  return event;
}

export async function updateEvent(id: string, data: Contract.EventData): Promise<void> {
  ordered(data.startMs, data.endMs);
  using store = await open();
  using event = existing(store, id);
  if (event.hasRecurrenceRules) throw new PlatformError("UNSUPPORTED_OPTION", "a recurring event");
  fill(event, data);
  try { store.saveEventSpanError(event, EK.EKSpanThisEvent); } catch (error) { throw objcError(error); }
}
updateEvent satisfies typeof Contract.updateEvent;

export async function deleteEvent(id: string): Promise<void> {
  using store = await open();
  // the identifier names a series by its first occurrence: from there on is all of it
  using event = existing(store, id);
  try { store.removeEventSpanError(event, EK.EKSpanFutureEvents); } catch (error) { throw objcError(error); }
}
deleteEvent satisfies typeof Contract.deleteEvent;
