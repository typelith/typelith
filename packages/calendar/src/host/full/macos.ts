// macOS @lapisui/calendar/full: EventKit through `lith bindgen swift` (../../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh)
// and @typelith/bindgen-darwin. Only requestPermission() shows the system's dialog: every other call checks the grant first.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as EK from "../../gen/macos.gen.js";

let installed = false;
function install(): void {
  if (!installed) { EK.installTransport(swiftTransport("EventKit")); installed = true; }
}

export async function getPermission(): Promise<Contract.CalendarPermission> {
  install();
  const kind = EK.EKEventStore.authorizationStatus({ kind: "event" }).kind;
  return kind === "notDetermined" ? "prompt" : kind === "fullAccess" ? "granted" : kind === "writeOnly" ? "write-only" : kind;
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.CalendarPermission> {
  install();
  // the system attributes a program outside a bundle to whoever started it
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "calendar access needs an application bundle");
  await using store = EK.EKEventStore.init();
  try {
    await store.requestFullAccessToEvents();
  } catch (error) {
    // a refusal may come as an error: what the user chose is the answer
    if (await getPermission() === "prompt") throw error;
  }
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

async function open(writeOnlyDoes = false): Promise<EK.EKEventStore> {
  const now = await getPermission();
  if (now !== "granted" && !(writeOnlyDoes && now === "write-only")) throw new PlatformError("PERMISSION_DENIED");
  return EK.EKEventStore.init();
}

async function read(event: EK.EKEvent): Promise<Contract.CalendarEvent> {
  const location = event.location();
  const out = { id: event.eventIdentifier() ?? "", title: event.title() ?? "", startMs: (event.startDate() ?? 0) * 1000,
    endMs: (event.endDate() ?? 0) * 1000, ...(location === undefined || location === "" ? {} : { location }) };
  await event.close();
  return out;
}

/** The framework raises (and the process ends) on an end before its start. */
function ordered(startMs: number, endMs: number): void {
  if (!(Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs)) throw new PlatformError("UNSUPPORTED_OPTION", "the range ends before it starts");
}

export async function listEvents(startMs: number, endMs: number): Promise<readonly Contract.CalendarEvent[]> {
  ordered(startMs, endMs);
  await using store = await open();
  await using predicate = store.predicateForEvents(startMs / 1000, endMs / 1000, undefined);
  const out: Contract.CalendarEvent[] = [];
  for (const event of store.events(predicate)) out.push(await read(event));
  return out;
}
listEvents satisfies typeof Contract.listEvents;

function fill(event: EK.EKEvent, data: Contract.EventData): void {
  event.setTitle(data.title);
  event.setStartDate(data.startMs / 1000);
  event.setEndDate(data.endMs / 1000);
  event.setLocation(data.location);
}

export async function createEvent(data: Contract.EventData): Promise<Contract.CalendarEvent> {
  ordered(data.startMs, data.endMs);
  await using store = await open(true);
  await using calendar = store.defaultCalendarForNewEvents();
  if (calendar === undefined) throw new PlatformError("INTERNAL", "there is no calendar for new events");
  await using event = EK.EKEvent.init(store);
  fill(event, data);
  event.setCalendar(calendar);
  store.saveSpan(event, { kind: "thisEvent" });
  return { ...data, id: event.eventIdentifier() ?? "" };
}
createEvent satisfies typeof Contract.createEvent;

async function existing(store: EK.EKEventStore, id: string): Promise<EK.EKEvent> {
  const event = store.event(id);
  if (event === undefined) throw new PlatformError("INTERNAL", `no event ${id}`);
  return event;
}

export async function updateEvent(id: string, data: Contract.EventData): Promise<void> {
  ordered(data.startMs, data.endMs);
  await using store = await open();
  await using event = await existing(store, id);
  if (event.hasRecurrenceRules()) throw new PlatformError("UNSUPPORTED_OPTION", "a recurring event");
  fill(event, data);
  store.saveSpan(event, { kind: "thisEvent" });
}
updateEvent satisfies typeof Contract.updateEvent;

export async function deleteEvent(id: string): Promise<void> {
  await using store = await open();
  // the identifier names a series by its first occurrence: from there on is all of it
  await using event = await existing(store, id);
  store.removeSpan(event, { kind: "futureEvents" });
}
deleteEvent satisfies typeof Contract.deleteEvent;
