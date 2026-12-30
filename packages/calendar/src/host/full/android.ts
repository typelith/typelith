import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
// Android @lapisui/calendar/full (isolated module calendar_full_android):
// READ_CALENDAR / WRITE_CALENDAR + CalendarContract full CRUD.
import type * as Contract from "../../contract.d.ts";
import { closeOwned, PlatformError } from "@lapisui/capability-types";
import { ContentUris, ContentValues, LapisHost, TimeZone, Uri, type ContentResolver, type Context } from "../../gen/android-full.gen.js";
import { fullApplicationContext } from "./android-bridge.js";

const READ_CALENDAR = "android.permission.READ_CALENDAR";
const WRITE_CALENDAR = "android.permission.WRITE_CALENDAR";
const PERMISSION_GRANTED = 0;

const CALENDARS_URI = "content://com.android.calendar/calendars";
const EVENTS_URI = "content://com.android.calendar/events";
const INSTANCES_URI = "content://com.android.calendar/instances/when";
const CONTRIBUTOR = 500; // Calendars.CAL_ACCESS_CONTRIBUTOR: the least that may add events

function checkPerm(app: Context): Contract.CalendarPermission {
  const read = app.checkSelfPermission(READ_CALENDAR) === PERMISSION_GRANTED;
  const write = app.checkSelfPermission(WRITE_CALENDAR) === PERMISSION_GRANTED;
  if (read && write) return "granted";
  if (write && !read) return "write-only";
  const asked = LapisHost.permissionAsked(READ_CALENDAR) || LapisHost.permissionAsked(WRITE_CALENDAR);
  return asked ? "denied" : "prompt";
}

function defaultCalendarId(cr: ContentResolver): bigint {
  const calUri = Uri.parse(CALENDARS_URI);
  if (calUri === undefined) throw new PlatformError("INTERNAL");
  try {
    const c = cr.query(calUri, ["_id", "isPrimary"], `calendar_access_level >= ${CONTRIBUTOR}`, undefined, "isPrimary DESC, _id ASC");
    if (c !== undefined) {
      try {
        if (c.moveToFirst()) {
          const idx = c.getColumnIndex("_id");
          if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
        }
      } finally {
        closeOwned(c);
      }
    }
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no calendar on this device accepts new events");
  } finally {
    void calUri.close();
  }
}

export const getPermission: typeof Contract.getPermission = async () => checkPerm(fullApplicationContext());

export const requestPermission: typeof Contract.requestPermission = async () => {
  const app = fullApplicationContext();
  if (checkPerm(app) === "granted") return "granted";
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [READ_CALENDAR, WRITE_CALENDAR], "request calendar permission");
  return checkPerm(app);
};

export const listEvents: typeof Contract.listEvents = async (startMs, endMs) => {
  const app = fullApplicationContext();
  if (app.checkSelfPermission(READ_CALENDAR) !== PERMISSION_GRANTED) throw new PlatformError("PERMISSION_DENIED");
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new PlatformError("UNSUPPORTED_OPTION", "invalid time range");
  // Instances, not Events: a recurring event is one Events row, with the time of its first occurrence and no end.
  const uri = Uri.parse(`${INSTANCES_URI}/${Math.floor(startMs)}/${Math.ceil(endMs)}`);
  if (uri === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  const out: Contract.CalendarEvent[] = [];
  try {
    const c = cr.query(uri, ["event_id", "title", "begin", "end", "eventLocation"], undefined, undefined, "begin ASC");
    if (c === undefined) throw new PlatformError("INTERNAL", "the calendar provider did not answer");
    {
      try {
        if (c.moveToFirst()) {
          const idIdx = c.getColumnIndex("event_id");
          const titleIdx = c.getColumnIndex("title");
          const startIdx = c.getColumnIndex("begin");
          const endIdx = c.getColumnIndex("end");
          const locIdx = c.getColumnIndex("eventLocation");
          do {
            if (idIdx >= 0 && !c.isNull(idIdx)) {
              const loc = locIdx >= 0 && !c.isNull(locIdx) ? c.getString(locIdx) : undefined;
              out.push({
                id: String(c.getLong(idIdx)),
                title: titleIdx >= 0 && !c.isNull(titleIdx) ? c.getString(titleIdx) ?? "" : "",
                startMs: startIdx >= 0 && !c.isNull(startIdx) ? Number(c.getLong(startIdx)) : 0,
                endMs: endIdx >= 0 && !c.isNull(endIdx) ? Number(c.getLong(endIdx)) : 0,
                ...(loc !== undefined && loc !== "" ? { location: loc } : {}),
              });
            }
          } while (c.moveToNext());
        }
      } finally {
        closeOwned(c);
      }
    }
  } finally {
    void uri.close();
    void cr.close();
  }
  return out;
};

/** Refuses what needs a query first: write-only access allows none. */
function requireQueries(perm: Contract.CalendarPermission, why: string): void {
  if (perm !== "granted") throw new PlatformError("PERMISSION_DENIED", perm === "write-only" ? why : undefined);
}

function checkEvent(event: Contract.EventData): void {
  if (!event.title || !Number.isFinite(event.startMs) || !Number.isFinite(event.endMs) || event.endMs < event.startMs) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid calendar event");
  }
}

export const createEvent: typeof Contract.createEvent = async event => {
  const app = fullApplicationContext();
  requireQueries(checkPerm(app), "the calendar for the event cannot be looked up without READ_CALENDAR");
  checkEvent(event);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const uri = Uri.parse(EVENTS_URI);
  if (uri === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  const tz = TimeZone.getDefault();
  const tzId = tz?.getID() ?? "UTC";
  void tz?.close();
  const values = ContentValues.init();
  try {
    const calId = defaultCalendarId(cr);
    values.putStringLong("calendar_id", calId);
    values.putStringString("title", event.title);
    values.putStringLong("dtstart", BigInt(Math.round(event.startMs)));
    values.putStringLong("dtend", BigInt(Math.round(event.endMs)));
    values.putStringString("eventTimezone", tzId);
    if (event.location !== undefined) values.putStringString("eventLocation", event.location);
    const inserted = cr.insert(uri, values);
    if (inserted === undefined) throw new PlatformError("INTERNAL", "CalendarContract insert returned null");
    const id = String(ContentUris.parseId(inserted));
    void inserted.close();
    return { id, title: event.title, startMs: event.startMs, endMs: event.endMs, ...(event.location !== undefined ? { location: event.location } : {}) };
  } finally {
    void values.close();
    void uri.close();
    void cr.close();
  }
};

function isRecurring(cr: ContentResolver, event: Uri): boolean {
  const c = cr.query(event, ["rrule", "rdate"], undefined, undefined, undefined);
  if (c === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE", "the calendar provider did not answer");
  try {
    return c.moveToFirst() && ["rrule", "rdate"].some(name => !c.isNull(c.getColumnIndex(name)));
  } finally {
    closeOwned(c);
  }
}

export const updateEvent: typeof Contract.updateEvent = async (id, event) => {
  const app = fullApplicationContext();
  requireQueries(checkPerm(app), "whether the event is a recurring one cannot be looked up without READ_CALENDAR");
  if (!/^\d+$/.test(id)) throw new PlatformError("UNSUPPORTED_OPTION", `invalid event id: ${id}`);
  checkEvent(event);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const base = Uri.parse(EVENTS_URI);
  if (base === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  const itemUri = ContentUris.withAppendedId(base, BigInt(id));
  void base.close();
  const values = ContentValues.init();
  try {
    if (isRecurring(cr, itemUri)) throw new PlatformError("UNSUPPORTED_OPTION", "one occurrence of a recurring event cannot be changed");
    values.putStringString("title", event.title);
    values.putStringLong("dtstart", BigInt(Math.round(event.startMs)));
    values.putStringLong("dtend", BigInt(Math.round(event.endMs)));
    if (event.location !== undefined && event.location !== "") {
      values.putStringString("eventLocation", event.location);
    } else {
      values.putStringString("eventLocation", undefined);
    }
    const count = cr.update(itemUri, values, undefined, undefined);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `event not found: ${id}`);
  } finally {
    void values.close();
    void itemUri.close();
    void cr.close();
  }
};

export const deleteEvent: typeof Contract.deleteEvent = async id => {
  const app = fullApplicationContext();
  const perm = checkPerm(app);
  if (perm !== "granted" && perm !== "write-only") throw new PlatformError("PERMISSION_DENIED");
  if (!/^\d+$/.test(id)) throw new PlatformError("UNSUPPORTED_OPTION", `invalid event id: ${id}`);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const base = Uri.parse(EVENTS_URI);
  if (base === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  const itemUri = ContentUris.withAppendedId(base, BigInt(id));
  void base.close();
  try {
    const count = cr.delete_(itemUri, undefined, undefined);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `event not found: ${id}`);
  } finally {
    void itemUri.close();
    void cr.close();
  }
};
