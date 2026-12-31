// @lapisui/contacts on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("Cursor closes before releasing the JNI handle on close failure", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/android.ts", import.meta.url), "close");
  await assert.rejects(host.pickContact(), /close/);
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

test("a chosen entry that cannot be read is an error, not a cancelled pick", async () => {
  const { androidHost } = await import("../../bindgen-android/test-support/host.mjs");
  const picker = (tag, cursor, code = -1) => androidHost(new URL("../src/host/android.ts?" + tag, import.meta.url), `
    const close = async () => {}, uri = { close };
    const cursor = { close, close_() {}, getColumnIndex: () => 0, ${cursor ?? ""} };
    export const applicationContext = () => ({ getContentResolver: () => ({ close, query: () => ${cursor === null ? "undefined" : "cursor"} }) });
    export const Uri = { parse: () => uri }, Intent = { initStringUri: () => ({ close }) };
    export const LapisHost = { launchIntentForResult(intent, done) { done(${code}, { close, getData: () => uri }); return true; } };
  `).then(({ host }) => host);
  for (const [tag, cursor] of [["silent", null], ["empty", "moveToFirst: () => false"], ["null", "moveToFirst: () => true, isNull: () => true"]]) {
    const host = await picker(tag, cursor);
    await assert.rejects(host.pickPhone(), { code: "INTERNAL" }, tag);
    await assert.rejects(host.pickEmail(), { code: "INTERNAL" }, tag);
  }
  assert.deepEqual(await (await picker("nameless", "moveToFirst: () => true, isNull: () => true")).pickContact(), { displayName: "" });
  assert.equal(await (await picker("cancelled", null, 0)).pickPhone(), null);
});

test("contacts and calendar are read with the read permission alone", async () => {
  const { androidHost } = await import("../../bindgen-android/test-support/host.mjs");
  for (const [pkg, list] of [["contacts", "listContacts"], ["calendar", "listEvents"]]) {
    const { host, fixture } = await androidHost(new URL(`../../${pkg}/src/host/full/android.ts?read`, import.meta.url), `
      export let granted = "READ";
      export const grant = name => { granted = name; };
      const resolver = { async close() {}, query: () => ({ moveToFirst: () => false, close_() {}, async close() {}, getColumnIndex: () => 0 }) };
      export const fullApplicationContext = () => ({ checkSelfPermission: name => name.includes(granted) ? 0 : -1, getContentResolver: () => resolver });
      export const LapisHost = {}, ContentValues = {}, ContentUris = {}, ContentProviderOperation = {}, TimeZone = {}, Uri = { parse: () => ({ async close() {} }) };
    `);
    assert.deepEqual(await host[list](0, 1), [], pkg);
    fixture.grant("WRITE");
    await assert.rejects(host[list](0, 1), { code: "PERMISSION_DENIED" }, pkg);
  }
});
