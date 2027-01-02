// @lapisui/calendar on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost, cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("Cursor closes before releasing the JNI handle on early return", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/full/android.ts", import.meta.url), "");
  await host.create({ title: "x", startMs: 0, endMs: 1 });
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

test("write-only access creates and updates nothing: what must be looked up first cannot be", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/full/android.ts?write-only", import.meta.url), `
    export const state = { readable: false, rows: 1, asked: 0, changed: 0 };
    const resource = {
      close() {}, [Symbol.dispose]() {},
      query() {
        state.asked++;
        if (!state.readable) throw Error("SecurityException");
        return state.rows === null ? null : { moveToFirst: () => state.rows > 0, getColumnIndex: () => 0, isNull: () => true, close_() {}, close() {}, [Symbol.dispose]() {} };
      },
      insert() { state.changed++; return resource; },
      update() { state.changed++; return 1; },
    };
    export const application = () => ({});
    export const hasPermission = name => name.endsWith("WRITE_CALENDAR") || state.readable;
    export const permissionAsked = () => false, requestPermissions = async () => {};
    export class Context { getContentResolver() { return resource; } }
    export const Uri = { parse: () => resource }, ContentUris = { withAppendedId: () => resource }, TimeZone = { getDefault: () => null };
    export const ContentValues = { create: () => ({ close() {}, [Symbol.dispose]() {}, putStringLong() {}, put() {} }) };
  `);
  const event = { title: "x", startMs: 0, endMs: 1 };
  assert.equal(await host.permission.get(), "write-only");
  await assert.rejects(host.update("1", event), { code: "PERMISSION_DENIED" });
  await assert.rejects(host.create(event), { code: "PERMISSION_DENIED" });
  assert.deepEqual([fixture.state.asked, fixture.state.changed], [0, 0]);
  fixture.state.readable = true;
  assert.equal(await host.permission.get(), "granted");
  for (const bad of [{ title: "" }, { startMs: NaN }, { endMs: -1 }]) await assert.rejects(host.update("1", { ...event, ...bad }), { code: "UNSUPPORTED_OPTION" });
  fixture.state.rows = null;
  await assert.rejects(host.update("1", event), { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(fixture.state.changed, 0);
  fixture.state.rows = 1;
  await host.update("1", event);
  assert.equal(fixture.state.changed, 1);
});

test("an update without a location clears it, and a query that cannot be made or answered is refused", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/full/android.ts?host", import.meta.url), `
    export const written = [];
    const close = () => {}, dispose = { close, [Symbol.dispose]() {} };
    const cursor = { moveToFirst: () => false, getColumnIndex: () => 0, close_() {}, ...dispose };
    const resolver = { ...dispose, update: () => 1, query: uri => uri.path.includes("instances") ? null : cursor };
    export const application = () => ({}), hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
    export class Context { getContentResolver() { return resolver; } }
    export const Uri = { parse: path => ({ path, ...dispose }) }, ContentUris = { withAppendedId: base => ({ path: base.path, ...dispose }) };
    export const ContentValues = { create: () => ({ ...dispose, putStringLong() {}, put: (key, value) => written.push([key, value]) }) };
    export const TimeZone = {};
  `);
  await host.update("1", { title: "a", startMs: 1, endMs: 2 });
  assert.deepEqual(fixture.written, [["title", "a"], ["eventLocation", null]]);
  await assert.rejects(host.list(Number.NaN, 2), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(host.list(5, 2), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(host.list(1, 2), { code: "INTERNAL" });
});
