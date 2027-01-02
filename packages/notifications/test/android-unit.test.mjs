// @lapisui/notifications on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };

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
  const channel = importance => ({ getImportance: () => importance, close: () => { closed++; } });
  assert.throws(() => requireChannel(null, "news"), { code: "UNSUPPORTED_OPTION" });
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
  const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  const recorder = name => new Proxy(dispose(), { get: (own, key) => own[key] ?? ((...args) => { calls.push([name + "." + key, ...args]); return recorder(key); }) });
  export const state = { sdk: 35 };
  export const Build_VERSION = { get SDK_INT() { return state.sdk; } };
  export const hasPermission = () => true;
  export const permissionAsked = () => true;
  export const requestPermissions = async () => {};
  const manager = dispose({
    areNotificationsEnabled: () => true,
    async createNotificationChannel() {},
    async getNotificationChannel() { return dispose({ getImportance: () => 3 }); },
    async notify() {},
    async cancel() {},
  });
  export class NotificationManager {
    constructor(svc) { this._svc = svc; }
    areNotificationsEnabled() { return this._svc.areNotificationsEnabled(); }
    createNotificationChannel(c) { return this._svc.createNotificationChannel(c); }
    getNotificationChannel(id) { return this._svc.getNotificationChannel(id); }
    notify(t, i, n) { return this._svc.notify(t, i, n); }
    cancel(t, i) { return this._svc.cancel(t, i); }
    close() {}
    [Symbol.dispose]() {}
  }
  export const NotificationChannel = { create: () => dispose() };
  export const LapisReceiver_InteractionListener = {
    implement(m) { return { ...m, ref() { return this; }, close() { calls.push(["close"]); } }; },
  };
  ${definitions}
`);

test("the icon of a notice is its small icon; the system's stands in for none", async () => {
  const { host, fixture: { calls } } = await recorded("../src/host/android.ts?icon", `
    export const application = () => ({});
    export const systemService = () => dispose({ as: () => manager });
    export const LapisReceiver = { notificationPendingIntent: () => null }, R_drawable = { ic_dialog_info: 7 };
    export const Notification_Action_Builder = {}, RemoteInput_Builder = {}, Notification_BigTextStyle = {};
    export const Icon = { createWithData: (bytes, from, count) => dispose({ bytes: bytes.length, from, count }) };
    export const Notification_Builder = { create: () => recorder("builder") };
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
  const { host, fixture: { calls, state } } = await recorded("../src/host/android.ts?lock", `
    export const application = () => ({});
    export const systemService = () => dispose({ as: () => manager });
    export const LapisReceiver = { notificationPendingIntent: () => dispose(), requireAuthentication(button) { calls.push(["guard", button.title]); } }, R_drawable = { ic_dialog_info: 7 };
    export const Notification_Action_Builder = { create: (icon, title) => dispose({ title, build: () => dispose({ title }) }) };
    export const RemoteInput_Builder = {}, Notification_BigTextStyle = {}, Icon = {};
    export const Notification_Builder = { create: () => recorder("builder") };
  `);
  const notice = { id: "a", title: "A", actions: [{ id: "allow", title: "Allow", authenticationRequired: true }, { id: "later", title: "Later" }] };
  const shown = async sdk => {
    state.sdk = sdk;
    calls.length = 0;
    await host.show(notice);
    return calls.filter(c => c[0] === "guard" || c[0] === "builder.addAction").map(c => [c[0], c[1].title ?? c[1]]);
  };
  assert.deepEqual(await shown(31), [["guard", "Allow"], ["builder.addAction", "Allow"], ["builder.addAction", "Later"]]);
  assert.equal(await host.canRequireAuthentication(), true);
  assert.deepEqual(await shown(30), [["builder.addAction", "Later"]]);
  assert.equal(await host.canRequireAuthentication(), false);
});

const ALARM_BASE = `
  export class Context { constructor(app) { this._app = app; } getPackageName() { return this._app.getPackageName(); } }
  export class AppOpsManager { constructor(s) { this._s = s; } checkOpNoThrow(...a) { return this._s.checkOpNoThrow(...a); } close() {} [Symbol.dispose]() {} }
  export class AlarmManager { static RTC_WAKEUP = 0; constructor(s) { this._s = s; } setExactAndAllowWhileIdle(...a) { return this._s.setExactAndAllowWhileIdle(...a); } cancel(...a) { return this._s.cancel(...a); } close() {} [Symbol.dispose]() {} }
  export const Process = { myUid: () => 1 };
  export const application = () => ({ getPackageName: () => "p" });
`;

test("an alarm leaves its icon for the receiver, and clears the one of an earlier alarm", async () => {
  const { host, fixture: { calls } } = await recorded("../src/host/alarm/android.ts?icon", `
    ${ALARM_BASE}
    export const systemService = name => dispose({ as: () => name === "appops" ? { checkOpNoThrow: () => 0 } : name === "notification" ? manager : { async setExactAndAllowWhileIdle() {} } });
    export const LapisReceiver = { async setNoticeIcon(app, id, png) { calls.push(["icon", id, png !== null && png.length > 8]); }, async saveAlarm(app, id) { calls.push(["save", id]); }, alarmPendingIntent: () => dispose() };
  `);
  await host.schedule({ id: "a", title: "A", icon }, 1e12);
  await host.schedule({ id: "a", title: "A" }, 1e12);
  assert.deepEqual(calls, [["icon", "a", true], ["save", "a"], ["icon", "a", false], ["save", "a"]]);
});

/** schedule with one of the calls it makes replaced; what reached AlarmManager is in `calls`. */
const alarmHost = async (tag, { enabled = true, save = "" } = {}) => recorded(`../src/host/alarm/android.ts?${tag}`, `
  ${ALARM_BASE}
  const nm = { ...manager, areNotificationsEnabled: () => ${enabled} };
  const am = { async setExactAndAllowWhileIdle() { calls.push("set"); } };
  export const systemService = name => dispose({ as: () => name === "appops" ? { checkOpNoThrow: () => 0 } : name === "notification" ? nm : am });
  export const LapisReceiver = { async setNoticeIcon() {}, async saveAlarm() { ${save} calls.push("save"); }, async removeAlarm() { calls.push("remove"); }, alarmPendingIntent: () => dispose() };
`);

test("an alarm whose notice could not be shown is refused, not registered", async () => {
  const { host, fixture: { calls } } = await alarmHost("disabled", { enabled: false });
  await assert.rejects(host.schedule({ id: "a", title: "A" }, 1e12), { code: "PERMISSION_DENIED" });
  assert.deepEqual(calls, []);
  assert.ok(pkg.lith.android["./alarm"].permissions.includes("android.permission.POST_NOTIFICATIONS"));
});

test("an alarm that could not be saved is not registered", async () => {
  const { host, fixture: { calls } } = await alarmHost("unsaved", { save: `throw new Error("no space left");` });
  await assert.rejects(host.schedule({ id: "a", title: "A" }, 1e12), /no space left/);
  assert.deepEqual(calls, []);
});

test("interactions delivers pending and live events, finishes via LapisReceiver, and releases on abort", async () => {
  const { host, fixture: { calls, state } } = await recorded("../src/host/android.ts?interactions", `
    export const application = () => ({});
    export const systemService = () => dispose({ as: () => manager });
    export const R_drawable = { ic_dialog_info: 7 }, Notification_Action_Builder = {}, RemoteInput_Builder = {}, Notification_BigTextStyle = {}, Icon = {}, Notification_Builder = {};
    export const LapisReceiver = {
      addInteractionListener(l) { calls.push(["add"]); state.listener = l; return 7; },
      removeInteractionListener(t) { calls.push(["remove", t]); },
      async pendingInteractions() { if (state.fail) throw new Error("boom"); return ["d1\\tn1\\tapprove\\t\\\\0"]; },
      async ackInteraction(_app, id) { calls.push(["ack", id]); },
    };
  `);
  const stop = new AbortController();
  const feed = host.interactions({ signal: stop.signal });
  const it = feed[Symbol.asyncIterator]();
  const first = (await it.next()).value;
  assert.deepEqual([first.deliveryId, first.notificationId, first.actionId, first.reply], ["d1", "n1", "approve", null]);
  await first.finish();
  stop.abort();
  assert.equal((await it.next()).done, true);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(calls, [["add"], ["ack", "d1"], ["remove", 7], ["close"]]);

  state.fail = true;
  const broken = host.interactions();
  await assert.rejects(broken[Symbol.asyncIterator]().next(), { code: "INTERNAL" });
});
