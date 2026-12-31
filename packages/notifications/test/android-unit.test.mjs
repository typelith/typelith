// @lapisui/notifications on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { IMPORTANCE, checkAlarmTime, checkNotice, decodeInteractionLine, encodeActionRow, permissionOf, requireChannel } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { icon, notIcon } from "./icon-source.ts";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
