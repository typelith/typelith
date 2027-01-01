import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { actionIdOf, actionKey, alarmInterval, permissionOf } from "../src/host/macos-map.ts";

const body = "com.apple.UNNotificationDefaultActionIdentifier";
const dismiss = "com.apple.UNNotificationDismissActionIdentifier";

test("a system action and a button with its identifier are different", () => {
  assert.equal(actionIdOf(body), null);
  assert.equal(actionIdOf(dismiss), undefined);
  for (const id of [body, dismiss, ":" + body, ":" + dismiss, "::", "default", "go"]) {
    assert.equal(actionIdOf(actionKey(id)), id);
  }
});

test("the interval is elapsed seconds even across a daylight saving transition", () => {
  const now = Date.parse("2026-11-01T01:59:59.250-07:00");
  assert.equal(alarmInterval(Date.parse("2026-11-01T01:00:00.500-08:00"), now), 1.25);
  assert.equal(alarmInterval(now + 1, now), 0.001);
  for (const time of [now, now - 1, 1]) assert.equal(alarmInterval(time, now), 0.001, "a time that has passed");
  for (const time of [0, -1, NaN, Infinity, -Infinity, Number.MAX_VALUE]) {
    assert.throws(() => alarmInterval(time, now), { code: "UNSUPPORTED_OPTION" });
  }
});

test("authorization, including permission for quiet delivery", () => {
  assert.deepEqual(["notDetermined", "denied", "provisional", "authorized"].map(kind => permissionOf({ kind })),
    ["prompt", "denied", "granted", "granted"]);
});

// The framework boundary only. Each request copies its content and trigger before the original handles close.
async function application() {
  const state = { kind: "notDetermined", added: [], removed: [], delivered: [], delegates: 0, calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "lith:process": 'export const execPath = "/Test.app/Contents/MacOS/Test";',
    "@typelith/bindgen-darwin": "export const swiftTransport = () => ({});",
    "../gen/macos.gen.js": `
      export const installTransport = () => {};
      const handle = props => ({ async close() {}, async [Symbol.asyncDispose]() { await this.close(); }, ...props });
      const center = {
        async notificationSettings() { return handle({ authorizationStatus: () => ({ kind: state.kind }) }); },
        async add(request) {
          if (state.fail) { state.kind = "denied"; throw Error("refused"); }
          state.added.push(request);
          state.calls.push(request.content.title);
        },
        removePendingNotificationRequests(ids) { state.removed.push(ids); state.calls.push("cancel"); },
        removeDeliveredNotifications(ids) { state.delivered.push(ids); },
        async notificationCategories() { return state.categories ?? [handle({ identifier: () => "earlier" })]; },
        setNotificationCategories(categories) { state.categories = categories; },
        setDelegate(delegate) { state.delegate = delegate; },
      };
      export const UNUserNotificationCenter = { current: () => center };
      export const UNNotificationActionOptions = { init: () => handle({}) };
      export const UNNotificationCategoryOptions = UNNotificationActionOptions;
      export const UNNotificationAction = { initIdentifierTitleOptions: (id, title) => handle({ id, title }) };
      export const UNNotificationCategory = { initIdentifierActionsIntentIdentifiersOptions: (id, actions) => handle({ identifier: () => id, actions }) };
      export const UNNotificationSound = { default_: () => handle({}) };
      export const UNMutableNotificationContent = { init: () => handle({ handle: {},
        setTitle(v) { this.handle.title = v; }, setBody(v) { this.handle.body = v; },
        setSound() { this.handle.sound = true; }, setCategoryIdentifier(v) { this.handle.category = v; } }) };
      export const UNTimeIntervalNotificationTrigger = { init: (seconds, repeats) => handle({ handle: { seconds, repeats } }) };
      export class UNNotificationContent { constructor(handle) { this.handle = handle; } }
      export class UNNotificationTrigger extends UNNotificationContent {}
      export const UNNotificationRequest = { init: (id, content, trigger) => handle({ id, content: { ...content.handle }, trigger: trigger?.handle }) };
      export const Lith_UNUserNotificationCenterDelegate = { init: (_, receive) => {
        state.delegates++;
        return handle({ receive, async close() { state.delegates--; } });
      } };
    `,
  }, state);
  // The two public entries share the same center and channel registry.
  const alarm = await importWithStubs(new URL("../src/host/alarm/macos.ts", import.meta.url), {
    "../macos.js": "export const { removeNotice, getPermission, addNotice } = state;",
  }, host);
  return { alarm, host, state };
}

test("alarms require permission, including at the point the center accepts a request", async () => {
  const { alarm, host, state } = await application();
  const notice = { id: "one", title: "One" };
  const future = Date.now() + 60000;
  for (const kind of ["notDetermined", "denied"]) {
    state.kind = kind;
    assert.equal(await alarm.canScheduleExactAlarms(), false);
    await assert.rejects(alarm.scheduleExact(notice, future), { code: "PERMISSION_DENIED" });
    await assert.rejects(host.show(notice), { code: "PERMISSION_DENIED" });
  }
  state.kind = "provisional";
  assert.equal(await alarm.canScheduleExactAlarms(), true);
  state.fail = true;
  await assert.rejects(alarm.scheduleExact(notice, future), { code: "PERMISSION_DENIED" });
  assert.deepEqual(state.added, []);
});

test("show and alarms share channels, buttons and the center's replacement identifier", async () => {
  const { alarm, host, state } = await application();
  state.kind = "authorized";
  assert.equal(await alarm.canScheduleExactAlarms(), true);
  const notice = { id: "a", channelId: "quiet", title: "Tea", body: "Ready",
    actions: [{ id: body, title: "Go" }, { id: "lock", title: "Lock", authenticationRequired: true }] };
  await host.createChannel({ id: "quiet", name: "Quiet", importance: "low" });
  await host.show(notice);
  await alarm.scheduleExact(notice, Date.now() + 30000);
  await alarm.scheduleExact({ ...notice, title: "Coffee" }, Date.now() + 60000);
  const [immediate, first, second] = state.added;
  assert.equal(immediate.trigger, undefined);
  assert.deepEqual(first.content, immediate.content);
  assert.equal(state.categories.length, 2);
  assert.equal(state.categories[0].identifier(), "earlier");
  assert.deepEqual(first.content, { title: "Tea", body: "Ready", category: state.categories[1].identifier() });
  assert.deepEqual(state.categories[1].actions.map(a => actionIdOf(a.id)), [body]);
  assert.deepEqual([first.id, second.id, second.content.title], ["a", "a", "Coffee"]);
  assert.equal(first.trigger.repeats, false);
  assert.ok(first.trigger.seconds > 0 && first.trigger.seconds < second.trigger.seconds);
  assert.deepEqual(state.removed, []);
  await alarm.cancelExact("a");
  await alarm.cancelExact("a");
  assert.deepEqual(state.removed, [["a"], ["a"]]);
  assert.deepEqual(state.delivered, []);
  await host.cancel("a");
  assert.deepEqual(state.delivered, [["a"]]);
});

test("the last feed releases the delegate and a button is acknowledged once", async () => {
  const { host, state } = await application();
  const a = await host.interactions(), b = await host.interactions();
  await a.close();
  await a.close();
  assert.equal(state.delegates, 1);
  let answers = 0;
  const empty = { async close() {} };
  const request = { ...empty, identifier: () => "alarm" };
  const response = { ...empty, notification: () => ({ ...empty, request: () => request }), actionIdentifier: () => actionKey(dismiss) };
  state.delegate.receive(empty, response, { ...empty, call() { answers++; } });
  const next = b[Symbol.asyncIterator]();
  const { value } = await next.next();
  assert.deepEqual([value.notificationId, value.actionId, answers], ["alarm", dismiss, 0]);
  await value.ack();
  await value.ack();
  assert.equal(answers, 1);
  await b.close();
  await b.close();
  assert.equal((await next.next()).done, true);
  assert.equal(state.delegate, undefined);
  assert.equal(state.delegates, 0);
});

test("a slower first request cannot undo its replacement or cancellation", async () => {
  const { alarm, state } = await application();
  state.kind = "authorized";
  const time = Date.now() + 30000;
  await Promise.all([
    alarm.scheduleExact({ id: "a", title: "First", actions: [{ id: "go", title: "Go" }] }, time),
    alarm.scheduleExact({ id: "a", title: "Second" }, time),
    alarm.cancelExact("a"),
  ]);
  assert.deepEqual(state.calls, ["First", "Second", "cancel"]);
});

test("a feed opened while the last one closes gets a new delegate", async () => {
  const { host, state } = await application();
  const first = await host.interactions();
  const original = state.delegate;
  const closing = first.close();
  const second = await host.interactions();
  await closing;
  assert.notEqual(state.delegate, original);
  assert.equal(state.delegates, 1);
  await second.close();
  assert.equal(state.delegates, 0);
});
