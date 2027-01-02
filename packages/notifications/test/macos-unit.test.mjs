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
  assert.deepEqual([0n, 1n, 3n, 2n].map(permissionOf), ["prompt", "denied", "granted", "granted"]);
});

// The framework boundary only. Each request copies its content and trigger before the original handles close.
async function application() {
  const state = { status: 0n, delegate: null, added: [], removed: [], delivered: [], refs: 0, created: 0, calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "lith:process": 'export const execPath = "/Test.app/Contents/MacOS/Test";',
    "@lapisui/capability-types/objc": 'export const objcError = e => e, objcResult = f => new Promise((ok, no) => f((v, e) => e !== null ? no(e) : ok(v))), objcVoid = f => new Promise((ok, no) => f(e => e !== null ? no(e) : ok()));',
    "lith:ffi": `
      export const objc = {
        find: () => ({
          extend(def) {
            state.methods = def.methods;
            return {
              ref() { state.refs++; return this; },
              unref() { state.refs--; return this; },
              constructorMethod: () => () => {
                state.created++;
                return {
                  as: () => {
                    const obj = { close() {}, [Symbol.dispose]() {}, isSame(other) { return this === other; } };
                    return obj;
                  },
                  close() {},
                  [Symbol.dispose]() {},
                };
              },
            };
          },
        }),
      };
    `,
    "../gen/macos.gen.js": `
      export const UNAuthorizationOptionBadge = 1n, UNAuthorizationOptionSound = 2n, UNAuthorizationOptionAlert = 4n;
      export const UNNotificationPresentationOptionSound = 2n, UNNotificationPresentationOptionList = 8n, UNNotificationPresentationOptionBanner = 16n;
      const handle = props => Object.assign({ close() {}, [Symbol.dispose]() { this.close(); } }, props);
      const center = {
        get delegate() { return state.delegate; },
        set delegate(v) { state.delegate = v; },
        getNotificationSettingsWithCompletionHandler(cb) { queueMicrotask(() => cb(handle({ authorizationStatus: state.status }))); },
        addNotificationRequestWithCompletionHandler(request, cb) {
          queueMicrotask(() => {
            if (state.fail) { state.status = 1n; cb(Error("refused")); return; }
            state.added.push(request);
            state.calls.push(request.content.title);
            cb(null);
          });
        },
        removePendingNotificationRequestsWithIdentifiers(ids) { state.removed.push(ids); state.calls.push("cancel"); },
        removeDeliveredNotificationsWithIdentifiers(ids) { state.delivered.push(ids); },
        getNotificationCategoriesWithCompletionHandler(cb) { queueMicrotask(() => cb(new Set(state.categories ?? [handle({ identifier: "earlier" })]))); },
        setNotificationCategories(categories) { state.categories = [...categories]; },
      };
      export const UNUserNotificationCenter = { currentNotificationCenter: () => center };
      export class UNNotificationSettings { constructor(o) { return o; } }
      export class UNNotificationResponse { constructor(o) { return o; } }
      export const UNNotificationAction = { actionWithIdentifierTitleOptions: (id, title) => handle({ id, title }) };
      export class UNNotificationCategory {
        constructor(o) { return o; }
        static categoryWithIdentifierActionsIntentIdentifiersOptions(id, actions) { return handle({ identifier: id, actions }); }
      }
      export const UNNotificationSound = { get defaultSound() { return handle({}); } };
      export const UNMutableNotificationContent = { init: () => handle({ title: "", body: "" }) };
      export const UNTimeIntervalNotificationTrigger = { triggerWithTimeIntervalRepeats: (seconds, repeats) => handle({ seconds, repeats }) };
      export const UNNotificationRequest = { requestWithIdentifierContentTrigger: (id, content, trigger) => {
        const copy = { title: content.title, body: content.body };
        if (content.categoryIdentifier !== undefined) copy.category = content.categoryIdentifier;
        if (content.sound !== undefined) copy.sound = true;
        return handle({ id, content: copy, trigger: trigger ? { seconds: trigger.seconds, repeats: trigger.repeats } : undefined });
      } };
    `,
  }, state);
  // The two public entries share the same center and channel registry.
  const alarm = await importWithStubs(new URL("../src/host/alarm/macos.ts", import.meta.url), {
    "../macos.js": "export const { removeNotice, permission, addNotice } = state;",
  }, host);
  return { alarm, host, state };
}

test("alarms require permission, including at the point the center accepts a request", async () => {
  const { alarm, host, state } = await application();
  const notice = { id: "one", title: "One" };
  const future = Date.now() + 60000;
  for (const status of [0n, 1n]) {
    state.status = status;
    assert.equal(await alarm.available(), false);
    await assert.rejects(alarm.schedule(notice, future), { code: "PERMISSION_DENIED" });
    await assert.rejects(host.show(notice), { code: "PERMISSION_DENIED" });
  }
  state.status = 3n;
  assert.equal(await alarm.available(), true);
  state.fail = true;
  await assert.rejects(alarm.schedule(notice, future), { code: "PERMISSION_DENIED" });
  assert.deepEqual(state.added, []);
});

test("show and alarms share channels, buttons and the center's replacement identifier", async () => {
  const { alarm, host, state } = await application();
  state.status = 2n;
  assert.equal(await alarm.available(), true);
  const notice = { id: "a", channelId: "quiet", title: "Tea", body: "Ready",
    actions: [{ id: body, title: "Go" }, { id: "lock", title: "Lock", authenticationRequired: true }] };
  await host.createChannel({ id: "quiet", name: "Quiet", importance: "low" });
  await host.show(notice);
  await alarm.schedule(notice, Date.now() + 30000);
  await alarm.schedule({ ...notice, title: "Coffee" }, Date.now() + 60000);
  const [immediate, first, second] = state.added;
  assert.equal(immediate.trigger, undefined);
  assert.deepEqual(first.content, immediate.content);
  assert.equal(state.categories.length, 2);
  assert.equal(state.categories[0].identifier, "earlier");
  assert.deepEqual(first.content, { title: "Tea", body: "Ready", category: state.categories[1].identifier });
  assert.deepEqual(state.categories[1].actions.map(a => actionIdOf(a.id)), [body]);
  assert.deepEqual([first.id, second.id, second.content.title], ["a", "a", "Coffee"]);
  assert.equal(first.trigger.repeats, false);
  assert.ok(first.trigger.seconds > 0 && first.trigger.seconds < second.trigger.seconds);
  assert.deepEqual(state.removed, []);
  await alarm.cancel("a");
  await alarm.cancel("a");
  assert.deepEqual(state.removed, [["a"], ["a"]]);
  assert.deepEqual(state.delivered, []);
  await host.cancel("a");
  assert.deepEqual(state.delivered, [["a"]]);
});

test("the last feed releases the delegate and a button is finished once", async () => {
  const { host, state } = await application();
  const a = host.interactions(), b = host.interactions();
  await a.close();
  await a.close();
  assert.equal(state.created, 1);
  assert.equal(state.refs, 1);
  let answers = 0;
  const empty = { close() {}, [Symbol.dispose]() {} };
  const request = { ...empty, identifier: "alarm" };
  const response = { ...empty, notification: { ...empty, request }, actionIdentifier: actionKey(dismiss) };
  state.methods["userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:"].call(
    empty, empty, response, () => { answers++; },
  );
  const next = b[Symbol.asyncIterator]();
  const { value } = await next.next();
  assert.deepEqual([value.notificationId, value.actionId, answers], ["alarm", dismiss, 0]);
  await value.finish();
  await value.finish();
  assert.equal(answers, 1);
  await b.close();
  await b.close();
  assert.equal((await next.next()).done, true);
  assert.equal(state.delegate, null);
  assert.equal(state.refs, 0);
});

test("a slower first request cannot undo its replacement or cancellation", async () => {
  const { alarm, state } = await application();
  state.status = 2n;
  const time = Date.now() + 30000;
  await Promise.all([
    alarm.schedule({ id: "a", title: "First", actions: [{ id: "go", title: "Go" }] }, time),
    alarm.schedule({ id: "a", title: "Second" }, time),
    alarm.cancel("a"),
  ]);
  assert.deepEqual(state.calls, ["First", "Second", "cancel"]);
});

test("a feed opened while the last one closes re-attaches the delegate, and signal abort releases it", async () => {
  const { host, state } = await application();
  const first = host.interactions();
  const original = state.delegate;
  const closing = first.close();
  const stop = new AbortController();
  const second = host.interactions({ signal: stop.signal });
  await closing;
  assert.equal(state.delegate, original);
  assert.equal(state.created, 1);
  assert.equal(state.refs, 1);
  stop.abort();
  assert.equal((await second[Symbol.asyncIterator]().next()).done, true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(state.delegate, null);
  assert.equal(state.refs, 0);
});

test("an isolate that finds another delegate refuses at first read and only the owner clears it", { timeout: 5000 }, async () => {
  const { host, state } = await application();
  const foreign = { close() {}, [Symbol.dispose]() {}, isSame(other) { return this === other; } };
  state.delegate = foreign;
  const refused = host.interactions();
  await assert.rejects(refused[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OPTION" });
  assert.equal(state.delegate, foreign);
  assert.equal(state.created, 0);
  assert.equal(state.refs, 0);

  state.delegate = null;
  const owner = host.interactions();
  assert.notEqual(state.delegate, null);
  assert.equal(state.refs, 1);
  // If another party took over the delegate, closing this feed must not clear theirs.
  state.delegate = foreign;
  await owner.close();
  assert.equal(state.delegate, foreign);
  assert.equal(state.refs, 0);
});
