// @lapisui/calendar on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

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
