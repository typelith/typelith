// Android @lapisui/calendar/full over `jni` of `lith:ffi`:
// READ_CALENDAR / WRITE_CALENDAR + CalendarContract full CRUD.
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application, hasPermission, permissionAsked, requestPermissions } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  ContentUris,
  ContentValues,
  Context,
  TimeZone,
  Uri,
  type ContentResolver,
} from "../../gen/android-full.gen.js";

const READ_CALENDAR = "android.permission.READ_CALENDAR";
const WRITE_CALENDAR = "android.permission.WRITE_CALENDAR";

const CALENDARS_URI = "content://com.android.calendar/calendars";
const EVENTS_URI = "content://com.android.calendar/events";
const INSTANCES_URI = "content://com.android.calendar/instances/when";
const CONTRIBUTOR = 500; // Calendars.CAL_ACCESS_CONTRIBUTOR: the least that may add events

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

function checkPerm(): Contract.CalendarPermission {
  const read = hasPermission(READ_CALENDAR);
  const write = hasPermission(WRITE_CALENDAR);
  if (read && write) return "granted";
  if (write && !read) return "write-only";
  const asked = permissionAsked(READ_CALENDAR) || permissionAsked(WRITE_CALENDAR);
  return asked ? "denied" : "prompt";
}

async function defaultCalendarId(cr: ContentResolver): Promise<bigint> {
  using calUri = Uri.parse(CALENDARS_URI);
  if (calUri === null) throw new PlatformError("INTERNAL");
  using c = await cr.query(calUri, ["_id", "isPrimary"], `calendar_access_level >= ${CONTRIBUTOR}`, null, "isPrimary DESC, _id ASC");
  if (c !== null) {
    try {
      if (c.moveToFirst()) {
        const idx = c.getColumnIndex("_id");
        if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
      }
    } finally {
      c.close_();
    }
  }
  throw new PlatformError("HARDWARE_UNAVAILABLE", "no calendar on this device accepts new events");
}

export const permission: typeof Contract.permission = {
  async get() { return checkPerm(); },
  async request() {
    if (checkPerm() === "granted") return "granted";
    await requestPermissions([READ_CALENDAR, WRITE_CALENDAR], "request calendar permission");
    return checkPerm();
  },
};

export const list: typeof Contract.list = async (startMs, endMs) => {
  if (!hasPermission(READ_CALENDAR)) throw new PlatformError("PERMISSION_DENIED");
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new PlatformError("UNSUPPORTED_OPTION", "invalid time range");
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    // Instances, not Events: a recurring event is one Events row, with the time of its first occurrence and no end.
    using uri = Uri.parse(`${INSTANCES_URI}/${Math.floor(startMs)}/${Math.ceil(endMs)}`);
    if (uri === null) throw new PlatformError("INTERNAL");
    const out: Contract.CalendarEvent[] = [];
    using c = await cr.query(uri, ["event_id", "title", "begin", "end", "eventLocation"], null, null, "begin ASC");
    if (c === null) throw new PlatformError("INTERNAL", "the calendar provider did not answer");
    try {
      if (c.moveToFirst()) {
        const idIdx = c.getColumnIndex("event_id");
        const titleIdx = c.getColumnIndex("title");
        const startIdx = c.getColumnIndex("begin");
        const endIdx = c.getColumnIndex("end");
        const locIdx = c.getColumnIndex("eventLocation");
        do {
          if (idIdx >= 0 && !c.isNull(idIdx)) {
            const loc = locIdx >= 0 && !c.isNull(locIdx) ? c.getString(locIdx) : null;
            out.push({
              id: String(c.getLong(idIdx)),
              title: titleIdx >= 0 && !c.isNull(titleIdx) ? c.getString(titleIdx) ?? "" : "",
              startMs: startIdx >= 0 && !c.isNull(startIdx) ? Number(c.getLong(startIdx)) : 0,
              endMs: endIdx >= 0 && !c.isNull(endIdx) ? Number(c.getLong(endIdx)) : 0,
              ...(loc !== null && loc !== "" ? { location: loc } : {}),
            });
          }
        } while (c.moveToNext());
      }
    } finally {
      c.close_();
    }
    return out;
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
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

export const create: typeof Contract.create = async event => {
  requireQueries(checkPerm(), "the calendar for the event cannot be looked up without READ_CALENDAR");
  checkEvent(event);
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using uri = Uri.parse(EVENTS_URI);
    if (uri === null) throw new PlatformError("INTERNAL");
    let tzId = "UTC";
    {
      using tz = TimeZone.getDefault();
      tzId = tz?.getID() ?? "UTC";
    }
    using values = ContentValues.create();
    const calId = await defaultCalendarId(cr);
    values.putStringLong("calendar_id", calId);
    values.put("title", event.title);
    values.putStringLong("dtstart", BigInt(Math.round(event.startMs)));
    values.putStringLong("dtend", BigInt(Math.round(event.endMs)));
    values.put("eventTimezone", tzId);
    if (event.location !== undefined) values.put("eventLocation", event.location);
    using inserted = await cr.insert(uri, values);
    if (inserted === null) throw new PlatformError("INTERNAL", "CalendarContract insert returned null");
    const id = String(ContentUris.parseId(inserted));
    return { id, title: event.title, startMs: event.startMs, endMs: event.endMs, ...(event.location !== undefined ? { location: event.location } : {}) };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

async function isRecurring(cr: ContentResolver, event: Uri): Promise<boolean> {
  using c = await cr.query(event, ["rrule", "rdate"], null, null, null);
  if (c === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "the calendar provider did not answer");
  try {
    return c.moveToFirst() && ["rrule", "rdate"].some(name => !c.isNull(c.getColumnIndex(name)));
  } finally {
    c.close_();
  }
}

export const update: typeof Contract.update = async (id, event) => {
  requireQueries(checkPerm(), "whether the event is a recurring one cannot be looked up without READ_CALENDAR");
  if (!/^\d+$/.test(id)) throw new PlatformError("UNSUPPORTED_OPTION", `invalid event id: ${id}`);
  checkEvent(event);
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    let itemUri: Uri;
    {
      using base = Uri.parse(EVENTS_URI);
      if (base === null) throw new PlatformError("INTERNAL");
      itemUri = ContentUris.withAppendedId(base, BigInt(id));
    }
    using _item = itemUri;
    using values = ContentValues.create();
    if (await isRecurring(cr, itemUri)) throw new PlatformError("UNSUPPORTED_OPTION", "one occurrence of a recurring event cannot be changed");
    values.put("title", event.title);
    values.putStringLong("dtstart", BigInt(Math.round(event.startMs)));
    values.putStringLong("dtend", BigInt(Math.round(event.endMs)));
    if (event.location !== undefined && event.location !== "") {
      values.put("eventLocation", event.location);
    } else {
      values.put("eventLocation", null);
    }
    const count = await cr.update(itemUri, values, null, null);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `event not found: ${id}`);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const remove: typeof Contract.remove = async id => {
  const perm = checkPerm();
  if (perm !== "granted" && perm !== "write-only") throw new PlatformError("PERMISSION_DENIED");
  if (!/^\d+$/.test(id)) throw new PlatformError("UNSUPPORTED_OPTION", `invalid event id: ${id}`);
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    let itemUri: Uri;
    {
      using base = Uri.parse(EVENTS_URI);
      if (base === null) throw new PlatformError("INTERNAL");
      itemUri = ContentUris.withAppendedId(base, BigInt(id));
    }
    using _item = itemUri;
    const count = await cr.delete_(itemUri, null, null);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `event not found: ${id}`);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};
