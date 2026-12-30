// @lapisui/notifications + @lapisui/notifications/alarm on Android.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { icon } from "./icon-source.ts";
import { adb, afterPrefix, appPid, until, apiLevel, buildApk, findUiCenter, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2enotifications";
const skip = skipReason();

/** The posted notification records of the app in NotificationManagerService (`dumpsys notification --noredact`). */
function postedRecords(app = APP) {
  const text = shell("dumpsys", "notification", "--noredact");
  const records = text.split(/\n(?=\s*NotificationRecord\()/).filter(r => r.includes(`pkg=${app} `));
  return records.filter(r => !/tag=ranker_group/.test(r)).map(r => ({
    raw: r,
    tag: /tag=([^\s]+)/.exec(r)?.[1], channel: /channel=([^\s]+)/.exec(r)?.[1],
    title: /android\.title=(?:String|SpannableString) \((.*)\)/.exec(r)?.[1] ?? /android\.title=(.*)/.exec(r)?.[1],
    text: /android\.text=(?:String|SpannableString) \((.*)\)/.exec(r)?.[1] ?? /android\.text=(.*)/.exec(r)?.[1],
  }));
}
function screenshot(name) {
  if (!process.env.LITH_SHOTS) return;
  mkdirSync(process.env.LITH_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LITH_SHOTS, name + ".png"), spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }).stdout);
}
/** The window that has the focus: the only one `uiautomator dump` shows. */
const focused = () => shell("dumpsys", "window").match(/mCurrentFocus=.*/)?.[0] ?? "";
/** Opens the notification shade. Opened while another window is just coming to the front it stays visible without the focus. */
function openShade() {
  until(() => {
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    if (focused().includes("NotificationShade")) return true;
    shell("cmd", "statusbar", "collapse");
    shell("sleep", "1");
  }, "the notification shade has the focus");
}
const channels = () => [...shell("dumpsys", "notification", "--noredact").matchAll(/NotificationChannel\{mId='([^']+)'[^}]*?mName=([^,]+?),[^}]*?mImportance=(\d)/g)].map(m => ({ id: m[1], name: m[2], importance: Number(m[3]) }));

test("a progress notice is updated in place, stays until it is done and is cancelled by id", { skip: skip || (apiLevel < 33 ? "NOT RUN: emulator below API 33" : false) }, async () => {
  const appId = `${APP}.progress`;
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/progress-main.ts"), appId, name: "E2EProgress", mode: "release" });
  try {
    installAndStart(built.apk, appId, { before: () => { adb("shell", "pm", "grant", appId, "android.permission.POST_NOTIFICATIONS"); } });
    // Each step stays for some seconds after its line: what the system holds then.
    const at = step => {
      waitLog(ls => ls.includes(step) || undefined, step);
      shell("sleep", "1"); // until then the dump also lists it as enqueued
      return postedRecords(appId).map(r => ({
        tag: r.tag, title: r.title,
        progress: Number(/android\.progress=Integer \((\d+)\)/.exec(r.raw)?.[1] ?? NaN), moving: /android\.progressIndeterminate=Boolean \(true\)/.test(r.raw),
        icon: /icon=Icon\(typ=(\w+)/.exec(r.raw)?.[1],
        flags: /flags=(\S*)/.exec(r.raw)?.[1] ?? "",
      })).sort((a, b) => (a.tag < b.tag ? -1 : 1));
    };
    const started = at("started");
    assert.deepEqual(started.map(n => [n.tag, n.title, n.progress, n.moving]), [["job", "Building", 250, false], ["other", "Other", NaN, false]]);
    assert.match(started[0].flags, /ONGOING_EVENT/);
    assert.match(started[0].flags, /ONLY_ALERT_ONCE/);
    assert.doesNotMatch(started[1].flags, /ONGOING_EVENT|ONLY_ALERT_ONCE/);
    assert.deepEqual(started.map(n => n.icon), ["RESOURCE", "DATA"], "the icon of the notice, or the system's");
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    screenshot("progress");
    shell("cmd", "statusbar", "collapse");
    assert.deepEqual(at("updated").map(n => [n.tag, n.title, n.progress]), [["job", "Testing", 750], ["other", "Other", NaN]]);
    assert.deepEqual(at("moving").map(n => [n.tag, n.moving]), [["job", true], ["other", false]]);
    const done = at("finished");
    assert.deepEqual(done.map(n => [n.tag, n.title]), [["job", "Done"], ["other", "Other"]]);
    assert.doesNotMatch(done[0].flags, /ONGOING_EVENT/);
    assert.deepEqual(at("cancelled").map(n => n.tag), ["other"]);
  } finally {
    stopApp(appId);
    built.cleanup();
  }
});

for (const mode of ["dev", "release"]) {
  test(`a lith APK drives runtime permission dialog, actions, interactions, and exact alarms (${mode})`, { skip: skip || (apiLevel < 33 ? "NOT RUN: emulator below API 33" : false) }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/notifications-main.ts"), appId: APP, name: "E2ENotifications", mode });
    try {
      installAndStart(built.apk, APP, {
        before: () => {
          adb("shell", "pm", "revoke", APP, "android.permission.POST_NOTIFICATIONS");
          adb("shell", "appops", "set", APP, "SCHEDULE_EXACT_ALARM", "deny");
        },
      });
      const before = JSON.parse(waitLog(afterPrefix("before "), "before"));
      assert.equal(before.permission, "prompt", "not granted, not asked");
      assert.equal(before.show, "PERMISSION_DENIED");
      assert.equal(before.exact, false);
      assert.equal(before.scheduleDenied, "PERMISSION_DENIED", "scheduleExact refuses without SCHEDULE_EXACT_ALARM");
      assert.deepEqual(postedRecords(), []);

      // 1. Drive the REAL Android PermissionController dialog shown by requestPermission()
      waitLog(ls => ls.includes("requesting_perm") || undefined, "requesting_perm");
      const allowBtn = findUiCenter(/<node[^>]*resource-id="com\.android\.permissioncontroller:id\/permission_allow_button"[^>]*>/, 15);
      assert.ok(allowBtn, "Android PermissionController Allow button appeared on screen");
      adb("shell", "input", "tap", String(allowBtn.x), String(allowBtn.y));
      const granted = JSON.parse(waitLog(afterPrefix("granted "), "granted"));
      assert.deepEqual(granted, { permission: "granted", request: "granted" });

      // 2. Verify n3 (with Approve + Reply actions) in NotificationManagerService
      waitLog(ls => ls.includes("shown_action") || undefined, "shown_action");
      const n3 = postedRecords().find(p => p.tag === "n3");
      assert.ok(n3, "n3 posted in NotificationManagerService");
      assert.match(n3.raw, /actions=2/, "n3 has 2 actions in NotificationManagerService");
      assert.match(n3.raw, /"Approve"/);
      assert.match(n3.raw, /"Reply"/);

      // 3. Expand notification shade and tap the real "Approve" action button -> PendingIntent -> LapisReceiver -> interactions()
      waitLog(ls => ls.includes("listening_interactions") || undefined, "listening_interactions");
      openShade();
      let approveBtn = findUiCenter(/<node[^>]*text="Approve"[^>]*>/i, 4);
      for (let attempt = 0; attempt < 3 && !approveBtn; attempt++) {
        const exp = findUiCenter(/<node[^>]*resource-id="android:id\/expand_button"[^>]*>/, 2);
        if (exp) adb("shell", "input", "tap", String(exp.x), String(exp.y));
        else {
          const noticeNode = findUiCenter(/<node[^>]*text="Lith Action Notice"[^>]*>/, 2);
          if (noticeNode) adb("shell", "input", "swipe", String(noticeNode.x), String(noticeNode.y), String(noticeNode.x), String(noticeNode.y + 300), "300");
        }
        shell("sleep", "0.8");
        approveBtn = findUiCenter(/<node[^>]*text="Approve"[^>]*>/i, 4);
      }
      assert.ok(approveBtn, "Approve action button visible in notification shade");
      adb("shell", "input", "tap", String(approveBtn.x), String(approveBtn.y));
      shell("cmd", "statusbar", "collapse");
      const inter = JSON.parse(waitLog(afterPrefix("interaction "), "interaction"));
      assert.deepEqual(inter, { notificationId: "n3", actionId: "approve", reply: null, hasDeliveryId: true });

      // A tap on a notification's body brings the application back (here from the home screen) and is reported
      waitLog(ls => ls.includes("tap_me") || undefined, "tap_me");
      const pid = appPid(APP), front = () => shell("dumpsys", "activity", "activities").match(/topResumedActivity=.*/)?.[0] ?? "";
      shell("input", "keyevent", "KEYCODE_HOME");
      until(() => !front().includes(APP) || undefined, "the home screen is in front");
      openShade();
      const body = findUiCenter(/<node[^>]*text="Tap the body"[^>]*>/);
      assert.ok(body, "the notification is in the shade");
      adb("shell", "input", "tap", String(body.x), String(body.y));
      until(() => front().includes(`${APP}/lith.lapis.LapisActivity`) || undefined, "the application came to the front");
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("tapped "), "tapped")), { notificationId: "n0", actionId: null, reply: null });
      assert.equal(appPid(APP), pid);
      assert.equal(JSON.parse(waitLog(afterPrefix("no_channel "), "no_channel")), "UNSUPPORTED_OPTION");

      // 4. Verify channels + n1 + n2 notifications
      waitLog(ls => ls.includes("shown") || undefined, "shown");
      const posted = postedRecords();
      const n1 = posted.find(p => p.tag === "n1"), n2 = posted.find(p => p.tag === "n2");
      assert.ok(n1 && n2, "n1 and n2 posted");
      assert.deepEqual([n1.channel, n1.title, n1.text], ["e2e.high", "lith title ✓", "lith body"]);
      assert.equal(n2.channel, "lith.default");
      assert.equal(n2.title, "on the default channel");
      const ch = channels();
      assert.deepEqual(ch.find(c => c.id === "e2e.high"), { id: "e2e.high", name: "E2E High", importance: 4 });

      // 4. Grant SCHEDULE_EXACT_ALARM app-op, verify scheduleExact / cancelExact in dumpsys alarm, and assert alarm-fire fires!
      adb("shell", "appops", "set", APP, "SCHEDULE_EXACT_ALARM", "allow");
      assert.equal(JSON.parse(waitLog(afterPrefix("exact_allowed "), "exact_allowed")), true);
      waitLog(ls => ls.includes("alarms_scheduled") || undefined, "alarms_scheduled");
      const pendingSection = (dump) => {
        const start = dump.indexOf("Next alarm clock information:");
        const end = dump.indexOf("LazyAlarmStore stats:");
        return start >= 0 && end > start ? dump.slice(start, end) : dump;
      };
      const alarmDumpBefore = pendingSection(shell("dumpsys", "alarm"));
      assert.match(alarmDumpBefore, /lith\.alarm\.alarm-fire/, "pending alarms contain alarm-fire");
      assert.match(alarmDumpBefore, /lith\.alarm\.alarm-cancel/, "pending alarms contain alarm-cancel");
      waitLog(ls => ls.includes("alarm_cancelled") || undefined, "alarm_cancelled");
      const rawAfter = shell("dumpsys", "alarm");
      assert.doesNotMatch(pendingSection(rawAfter), /lith\.alarm\.alarm-cancel/, "cancelExact removed alarm-cancel from pending alarms");
      assert.match(rawAfter.slice(rawAfter.indexOf("Removal history:")), /lith\.alarm\.alarm-cancel/, "AlarmManager Removal history records alarm-cancel");

      // Wait for alarm-fire to trigger via AlarmManager -> LapisReceiver -> NotificationManager
      let fired;
      for (let i = 0; i < 30 && !fired; i++) {
        fired = postedRecords().find(p => p.tag === "alarm-fire");
        if (!fired) shell("sleep", "0.5");
      }
      assert.ok(fired, "AlarmManager fired alarm-fire and LapisReceiver posted the notification");
      assert.equal(fired.title, "Alarm Fired");
      assert.match(fired.raw, /icon=Icon\(typ=DATA/, "with the icon it was scheduled with");
      assert.equal(fired.text, "from AlarmManager");
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("cmd", "statusbar", "collapse");
      stopApp(APP);
      built.cleanup();
    }
  });

  test(`a lith APK rejects @lapisui/notifications/push with typed NOT_IMPLEMENTED (${mode})`, { skip }, async () => {
    const appId = `${APP}.push`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/push-main.ts"), appId, name: "E2EPush", mode });
    try {
      installAndStart(built.apk, appId);
      const res = JSON.parse(waitLog(afterPrefix("push "), "push"));
      assert.deepEqual(res, { reg: "NOT_IMPLEMENTED", unreg: "NOT_IMPLEMENTED" });
    } finally {
      stopApp(appId);
      built.cleanup();
    }
  });
}
