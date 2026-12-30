// @lapisui/notifications + @lapisui/notifications/alarm on Android.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { IMPORTANCE, checkAlarmTime, checkNotice, decodeInteractionLine, encodeActionRow, permissionOf, requireChannel } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { icon, notIcon } from "./icon-source.ts";
import { adb, afterPrefix, appPid, until, apiLevel, buildApk, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2enotifications";
const skip = skipReason();
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-alarm.sh", stem: "android-alarm" });

test("permission state, importance, notice actions, alarm timestamp and interaction encoding", () => {
  assert.equal(permissionOf(true, 35, true), "granted");
  assert.equal(permissionOf(false, 35, false, false), "prompt", "API 33+: not asked yet");
  assert.equal(permissionOf(false, 35, false, true), "denied", "API 33+: asked and denied");
  assert.equal(permissionOf(false, 35, true, false), "denied", "API 33+: granted at runtime but switched off by the user");
  assert.equal(permissionOf(false, 29, undefined), "denied", "no dialog before API 33");
  assert.deepEqual(IMPORTANCE, { low: 2, default: 3, high: 4 });
  assert.throws(() => checkNotice({ id: "", title: "t" }), { code: "UNSUPPORTED_OPTION" });
  assert.doesNotThrow(() => checkNotice({ id: "x", title: "t", actions: [{ id: "a", title: "A" }] }));
  assert.throws(() => checkNotice({ id: "x", title: "t", progress: 1.5 }), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => checkNotice({ id: "x", title: "t", actions: [{ id: "", title: "A" }] }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(checkAlarmTime(1700000000000.9), 1700000000000n);
  assert.throws(() => checkAlarmTime(0), { code: "UNSUPPORTED_OPTION" });
  assert.equal(encodeActionRow({ id: "a", title: "A", replyPlaceholder: "Type" }), "a\tA\tType");
  assert.equal(encodeActionRow({ id: "a", title: "A" }), "a\tA\t\\0");
  assert.equal(encodeActionRow({ id: "a", title: "A", authenticationRequired: true }), "a\tA\t\\0\tlocked");
  assert.deepEqual(decodeInteractionLine("d1\tn3\tapprove\t\\0"), { deliveryId: "d1", notificationId: "n3", actionId: "approve", reply: null });
  assert.deepEqual(decodeInteractionLine("d2\tn3\treply\thello\\tworld"), { deliveryId: "d2", notificationId: "n3", actionId: "reply", reply: "hello\tworld" });
});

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

test("a notice on an unknown or switched-off channel is refused", () => {
  let closed = 0;
  const channel = importance => ({ getImportance: () => importance, close: async () => { closed++; } });
  assert.throws(() => requireChannel(undefined, "news"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => requireChannel(channel(0), "news"), { code: "PERMISSION_DENIED" });
  assert.doesNotThrow(() => requireChannel(channel(3), "news"));
  assert.equal(closed, 2);
});

test("N-03 receiver authenticates all three pending intents before reading the event", async () => {
  const source = readFileSync(join(PKG, "../../crates/lapis-host/android/lith/lapis/LapisReceiver.java"), "utf8");
  assert.equal(source.match(/= authenticatedIntent\(ctx, /g)?.length, 3);
  assert.match(source, /static boolean opened\([^]*?!authentic\(ctx, intent\)\) return false;[^]*?recordInteraction/);
  assert.match(source, /new byte\[16\][^]*SecureRandom\(\).nextBytes/);
  assert.match(source, /onReceive\([^]*authentic\(context, intent\)\) return;\s*String event/);
});

/** The host module with recorded calls into Android. */
const recorded = (module, definitions) => androidHost(new URL(module, import.meta.url), `
  export const calls = [];
  const close = async () => {};
  const recorder = name => new Proxy({ close }, { get: (own, key) => own[key] ?? ((...args) => { calls.push([name + "." + key, ...args]); return recorder(key); }) });
  export const Build_VERSION = { SDK_INT: () => 35 }, LapisHost = { permissionAsked: () => true };
  const manager = { close, areNotificationsEnabled: () => true, createNotificationChannel() {}, getNotificationChannel: () => ({ getImportance: () => 3, close }), notifyStringIntNotification() {} };
  export const NotificationChannel = { init: () => ({ close }) };
  ${definitions}
`);

test("the icon of a notice is its small icon; the system's stands in for none", async () => {
  const { host, fixture: { calls } } = await recorded("../src/host/android.ts?icon", `
    export const applicationContext = () => ({ checkSelfPermission: () => 0, getSystemService: () => manager });
    export const LapisReceiver = { notificationPendingIntent() {} }, R_drawable = { ic_dialog_info: () => 7 };
    export const Notification_Action_Builder = {}, RemoteInput_Builder = {}, Notification_BigTextStyle = {};
    export const Icon = { createWithData: (bytes, from, count) => ({ bytes: bytes.length, from, count, close }) };
    export const Notification_Builder = { initContextString: () => recorder("builder") };
  `);
  await host.show({ id: "a", title: "A" });
  await host.show({ id: "b", title: "B", icon });
  const small = calls.filter(c => /setSmallIcon/.test(c[0]));
  assert.deepEqual(small.map(c => c[0]), ["builder.setSmallIcon", "builder.setSmallIconIcon"]);
  assert.equal(small[0][1], 7);
  assert.ok(small[1][1].bytes > 8 && small[1][1].bytes === small[1][1].count);
  await assert.rejects(host.show({ id: "c", title: "C", icon: notIcon }), { code: "UNSUPPORTED_OPTION" });
});

test("a button that requires authentication is guarded from Android 12 on and left out before", async () => {
  const { host, fixture: { calls, Build_VERSION } } = await recorded("../src/host/android.ts?lock", `
    export const applicationContext = () => ({ checkSelfPermission: () => 0, getSystemService: () => manager });
    export const LapisReceiver = { notificationPendingIntent: () => ({ close }), requireAuthentication(button) { calls.push(["guard", button.title]); } }, R_drawable = { ic_dialog_info: () => 7 };
    export const Notification_Action_Builder = { initIntCharSequencePendingIntent: (icon, title) => ({ title, build: () => ({ title, close }), close }) };
    export const RemoteInput_Builder = {}, Notification_BigTextStyle = {}, Icon = {};
    export const Notification_Builder = { initContextString: () => recorder("builder") };
  `);
  const notice = { id: "a", title: "A", actions: [{ id: "allow", title: "Allow", authenticationRequired: true }, { id: "later", title: "Later" }] };
  const shown = async sdk => {
    Build_VERSION.SDK_INT = () => sdk;
    calls.length = 0;
    await host.show(notice);
    return calls.filter(c => c[0] === "guard" || c[0] === "builder.addAction").map(c => [c[0], c[1].title ?? c[1]]);
  };
  assert.deepEqual(await shown(31), [["guard", "Allow"], ["builder.addAction", "Allow"], ["builder.addAction", "Later"]]);
  assert.equal(await host.canRequireAuthentication(), true);
  assert.deepEqual(await shown(30), [["builder.addAction", "Later"]]);
  assert.equal(await host.canRequireAuthentication(), false);
});

test("an alarm leaves its icon for the receiver, and clears the one of an earlier alarm", async () => {
  const { host, fixture: { calls } } = await recorded("../src/host/alarm/android.ts?icon", `
    export const alarmApplicationContext = () => ({ getPackageName: () => "p", getSystemServiceAsAppOpsManager: () => ({ checkOpNoThrow: () => 0, close }),
      getSystemServiceAsNotificationManager: () => manager, getSystemServiceAsAlarmManager: () => ({ setExactAndAllowWhileIdle() {}, close }) });
    export const Process = { myUid: () => 1 }, AlarmManager = { RTC_WAKEUP: () => 0 };
    export const LapisReceiver = { setNoticeIcon(app, id, png) { calls.push(["icon", id, png?.length > 8]); }, saveAlarm(app, id) { calls.push(["save", id]); }, alarmPendingIntent: () => ({ close }) };
  `);
  await host.scheduleExact({ id: "a", title: "A", icon }, 1e12);
  await host.scheduleExact({ id: "a", title: "A" }, 1e12);
  assert.deepEqual(calls, [["icon", "a", true], ["save", "a"], ["icon", "a", false], ["save", "a"]]);
});

/** scheduleExact with one of the calls it makes replaced; what reached AlarmManager is in `calls`. */
const alarmHost = async (tag, { enabled = true, save = "" } = {}) => recorded(`../src/host/alarm/android.ts?${tag}`, `
  export const alarmApplicationContext = () => ({ getPackageName: () => "p", getSystemServiceAsAppOpsManager: () => ({ checkOpNoThrow: () => 0, close }),
    getSystemServiceAsNotificationManager: () => ({ ...manager, areNotificationsEnabled: () => ${enabled} }),
    getSystemServiceAsAlarmManager: () => ({ setExactAndAllowWhileIdle() { calls.push("set"); }, close }) });
  export const Process = { myUid: () => 1 }, AlarmManager = { RTC_WAKEUP: () => 0 };
  export const LapisReceiver = { setNoticeIcon() {}, saveAlarm() { ${save} calls.push("save"); }, removeAlarm() { calls.push("remove"); }, alarmPendingIntent: () => ({ close }) };
`);

test("an alarm whose notice could not be shown is refused, not registered", async () => {
  const { host, fixture: { calls } } = await alarmHost("disabled", { enabled: false });
  await assert.rejects(host.scheduleExact({ id: "a", title: "A" }, 1e12), { code: "PERMISSION_DENIED" });
  assert.deepEqual(calls, []);
  const json = readFileSync(join(PKG, "lith-native.json"), "utf8");
  const alarm = json.slice(json.indexOf("notifications_alarm_android"));
  assert.match(alarm.slice(0, alarm.indexOf("]", alarm.indexOf('"permissions"'))), /POST_NOTIFICATIONS/, "an application that only imports /alarm declares the permission");
});

test("an alarm that could not be saved is not registered", async () => {
  const { host, fixture: { calls } } = await alarmHost("unsaved", { save: `throw new Error("no space left");` });
  await assert.rejects(host.scheduleExact({ id: "a", title: "A" }, 1e12), /no space left/);
  assert.deepEqual(calls, []);
});
