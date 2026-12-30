// @lapisui/calendar + /full on Android: drift checks + dev/release E2E against real CalendarProvider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ecalendar";
const skip = skipReason();
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-full.sh", stem: "android-full" });

const calendarId = name => new RegExp(`_id=(\\d+), name=${name}$`, "m").exec(
  shell("content", "query", "--uri", "content://com.android.calendar/calendars", "--projection", "_id:name"))?.[1];

function ensureLocalCalendar(name = "lith-local-cal", level = 700) {
  if (calendarId(name) !== undefined) return;
  const cmd = [
    "content insert",
    "--uri 'content://com.android.calendar/calendars?caller_is_syncadapter=true&account_name=lith@local&account_type=LOCAL'",
    "--bind account_name:s:lith@local",
    "--bind account_type:s:LOCAL",
    `--bind name:s:${name}`,
    "--bind 'calendar_displayName:s:Lith Local'",
    "--bind calendar_color:i:-16744193",
    `--bind calendar_access_level:i:${level}`,
    "--bind ownerAccount:s:lith@local",
    "--bind visible:i:1",
    "--bind sync_events:i:1",
    "--bind isPrimary:i:1",
  ].join(" ");
  const ins = adb("shell", cmd);
  assert.equal(ins.status, 0, `${ins.stdout}${ins.stderr}`);
}

for (const mode of ["dev", "release"]) {
  test(`a lith APK performs CalendarContract CRUD and ACTION_INSERT dialog handoff through @lapisui/calendar (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/calendar-main.ts"), appId: APP, name: "E2ECalendar", mode });
    try {
      // A read-only calendar (a holiday subscription) that sorts first must not receive the events
      ensureLocalCalendar("lith-read-only", 200);
      ensureLocalCalendar();
      adb("shell", `content delete --uri content://com.android.calendar/events --where "title='Lith Weekly'"`);
      const weekly = adb("shell", `content insert --uri content://com.android.calendar/events --bind calendar_id:l:${calendarId("lith-local-cal")} --bind title:s:'Lith Weekly' `
        + "--bind dtstart:l:1800000000000 --bind duration:s:PT1H --bind eventTimezone:s:UTC --bind 'rrule:s:FREQ=WEEKLY'");
      assert.equal(weekly.status, 0, weekly.stderr);
      installAndStart(built.apk, APP, {
        before: () => {
          adb("shell", "pm", "grant", "com.android.calendar", "android.permission.READ_CALENDAR");
          adb("shell", "pm", "grant", "com.android.calendar", "android.permission.WRITE_CALENDAR");
          adb("shell", "pm", "revoke", APP, "android.permission.READ_CALENDAR");
          adb("shell", "pm", "revoke", APP, "android.permission.WRITE_CALENDAR");
        },
      });
      const before = JSON.parse(waitLog(afterPrefix("before "), "before"));
      assert.deepEqual(before, { perm: "prompt", listDenied: "PERMISSION_DENIED" });

      waitLog(ls => ls.includes("awaiting_grant") || undefined, "awaiting_grant");
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.READ_CALENDAR").status, 0);
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.WRITE_CALENDAR").status, 0);

      const created = JSON.parse(waitLog(afterPrefix("created "), "created"));
      assert.ok(created.id.length > 0);
      assert.equal(created.title, "Lith Launch Review");

      const listed = JSON.parse(waitLog(afterPrefix("listed "), "listed"));
      assert.deepEqual(listed, { id: created.id, title: "Lith Launch Review", startMs: 1800000000000, endMs: 1800003600000, location: "Room 42" });

      const updated = JSON.parse(waitLog(afterPrefix("updated "), "updated"));
      assert.deepEqual(updated, { id: created.id, title: "Lith Launch Shipped", startMs: 1800000000000, endMs: 1800005400000, location: "Auditorium" });

      assert.deepEqual(JSON.parse(waitLog(afterPrefix("weekly "), "weekly")), { starts: [3, 4], lengths: [3600000, 3600000], update: "UNSUPPORTED_OPTION" });
      const owner = shell("content", "query", "--uri", `content://com.android.calendar/events/${created.id}`, "--projection", "calendar_id");
      assert.match(owner, new RegExp(`calendar_id=${calendarId("lith-local-cal")}\\b`));

      const deleted = JSON.parse(waitLog(afterPrefix("deleted "), "deleted"));
      assert.equal(deleted.gone, true);

      const qAfter = shell("content", "query", "--uri", "content://com.android.calendar/events", "--projection", "_id:title:deleted");
      assert.doesNotMatch(qAfter, /title=Lith Launch Shipped, deleted=0/, "deleteEvent removed event from CalendarProvider");

      assert.equal(JSON.parse(waitLog(afterPrefix("dialog "), "dialog")), "handed-off");
      // Ground truth in ActivityTaskManager: ACTION_INSERT targeting content://com.android.calendar/events resolved to com.android.calendar
      const atmLog = adb("logcat", "-d", "-s", "ActivityTaskManager:I").stdout;
      assert.match(atmLog, /act=android\.intent\.action\.INSERT\s+dat=content:\/\/com\.android\.calendar\/.*cmp=com\.android\.calendar\//,
        `ActivityTaskManager dispatched ACTION_INSERT to com.android.calendar (${atmLog.slice(-600)})`);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      shell("am", "force-stop", "com.android.calendar");
      stopApp(APP);
      built.cleanup();
    }
  });
}

import { androidHost, cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("Cursor closes before releasing the JNI handle on early return", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/full/android.ts", import.meta.url), "");
  await host.createEvent({ title: "x", startMs: 0, endMs: 1 });
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

test("write-only access creates and updates nothing: what must be looked up first cannot be", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/full/android.ts?write-only", import.meta.url), `
    export const state = { readable: false, rows: 1, asked: 0, changed: 0 };
    const resource = { async close() {}, query() { state.asked++; if (!state.readable) throw Error("SecurityException"); return state.rows === null ? undefined : { moveToFirst: () => state.rows > 0, getColumnIndex: () => 0, isNull: () => true, close_() {}, async close() {} }; },
      insert() { state.changed++; return resource; }, update() { state.changed++; return 1; } };
    export const fullApplicationContext = () => ({ checkSelfPermission: name => name.endsWith("WRITE_CALENDAR") || state.readable ? 0 : -1, getContentResolver: () => resource });
    export const Uri = { parse: () => resource }, ContentUris = { withAppendedId: () => resource }, TimeZone = { getDefault() {} }, LapisHost = {};
    export const ContentValues = { init: () => ({ async close() {}, putStringLong() {}, putStringString() {} }) };`);
  const event = { title: "x", startMs: 0, endMs: 1 };
  await assert.rejects(host.updateEvent("1", event), { code: "PERMISSION_DENIED" });
  await assert.rejects(host.createEvent(event), { code: "PERMISSION_DENIED" });
  assert.deepEqual([fixture.state.asked, fixture.state.changed], [0, 0]);
  fixture.state.readable = true;
  for (const bad of [{ title: "" }, { startMs: NaN }, { endMs: -1 }]) await assert.rejects(host.updateEvent("1", { ...event, ...bad }), { code: "UNSUPPORTED_OPTION" });
  fixture.state.rows = null;
  await assert.rejects(host.updateEvent("1", event), { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(fixture.state.changed, 0);
  fixture.state.rows = 1;
  await host.updateEvent("1", event);
  assert.equal(fixture.state.changed, 1);
});

test("an update without a location clears it, and a query that cannot be made or answered is refused", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/full/android.ts?host", import.meta.url), `
    export const written = [], close = async () => {};
    const cursor = { moveToFirst: () => false, getColumnIndex: () => 0, close_() {}, close };
    const resolver = { close, update: () => 1, query: uri => uri.path.includes("instances") ? undefined : cursor };
    export const fullApplicationContext = () => ({ checkSelfPermission: () => 0, getContentResolver: () => resolver });
    export const Uri = { parse: path => ({ path, close }) }, ContentUris = { withAppendedId: base => ({ path: base.path, close }) };
    export const ContentValues = { init: () => ({ close, putStringLong() {}, putStringString: (key, value) => written.push([key, value]) }) };
    export const LapisHost = {}, TimeZone = {};
  `);
  await host.updateEvent("1", { title: "a", startMs: 1, endMs: 2 });
  assert.deepEqual(fixture.written, [["title", "a"], ["eventLocation", undefined]]);
  await assert.rejects(host.listEvents(Number.NaN, 2), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(host.listEvents(5, 2), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(host.listEvents(1, 2), { code: "INTERNAL" });
});
