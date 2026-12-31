// @lapisui/calendar + /full on Android: dev/release E2E against real CalendarProvider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ecalendar";
const skip = skipReason();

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
