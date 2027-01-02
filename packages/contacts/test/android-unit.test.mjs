// @lapisui/contacts on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost, cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("Cursor closes before releasing the JNI handle on close failure", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/android.ts", import.meta.url), "close");
  await assert.rejects(host.pickContact(), /close/);
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

test("a chosen entry that cannot be read is an error, not a cancelled pick", async () => {
  const picker = (tag, cursor, code = -1) => androidHost(new URL("../src/host/android.ts?" + tag, import.meta.url), `
    const dispose = { close() {}, [Symbol.dispose]() {} };
    const uri = { ...dispose };
    const cursor = { ...dispose, close_() {}, getColumnIndex: () => 0, ${cursor ?? ""} };
    export const application = () => ({});
    export class Context { getContentResolver() { return { ...dispose, query: () => ${cursor === null ? "null" : "cursor"} }; } }
    export const launchActivityForResult = async () => ({ resultCode: ${code}, data: { ...dispose, getData: () => uri } });
    export const Uri = { parse: () => uri };
    export const Intent = Object.assign(
      class Intent { constructor(x) { Object.assign(this, x); } static create() { return { ...dispose }; } },
      { ACTION_PICK: "android.intent.action.PICK" },
    );
  `).then(({ host }) => host);
  for (const [tag, cursor] of [["silent", null], ["empty", "moveToFirst: () => false"], ["null", "moveToFirst: () => true, isNull: () => true"]]) {
    const host = await picker(tag, cursor);
    await assert.rejects(host.pickPhone(), { code: "INTERNAL" }, tag);
    await assert.rejects(host.pickEmail(), { code: "INTERNAL" }, tag);
  }
  assert.deepEqual(await (await picker("nameless", "moveToFirst: () => true, isNull: () => true")).pickContact(), { displayName: "" });
  assert.equal(await (await picker("cancelled", null, 0)).pickPhone(), null);
});

test("pickContact rejects with HARDWARE_UNAVAILABLE on launch failure and INTERNAL without an Activity", async () => {
  const { PlatformError } = await import("@lapisui/capability-types");
  let mode = "error";
  const prev = globalThis.__lithJniShim;
  globalThis.__lithJniShim = {
    running: () => true,
    staticMethod(cls, name) {
      if (cls === "lith.lapis.LapisContext" && name === "application") return () => ({});
      if (cls === "android.net.Uri" && name === "parse") return () => ({ close() {} });
      if (cls === "lith.lapis.LapisHost" && name === "launchIntentForResult") {
        return (_intent, cb) => {
          if (mode === "no-activity") return false;
          queueMicrotask(() => cb.methods.onResult.call(0, null, "android.content.ActivityNotFoundException"));
          return true;
        };
      }
      return undefined;
    },
    constructorMethod(cls) {
      if (cls === "android.content.Intent") return () => ({ close() {} });
      return undefined;
    },
  };
  try {
    const host = await import(new URL("../src/host/android.ts?launch-fail", import.meta.url));
    await assert.rejects(host.pickContact(), e => e instanceof PlatformError && e.code === "HARDWARE_UNAVAILABLE");
    mode = "no-activity";
    await assert.rejects(host.pickContact(), e => e instanceof PlatformError && e.code === "INTERNAL");
  } finally {
    globalThis.__lithJniShim = prev;
  }
});

test("contacts and calendar are read with the read permission alone", async () => {
  for (const [pkg, list] of [["contacts", "list"], ["calendar", "list"]]) {
    const { host, fixture } = await androidHost(new URL(`../../${pkg}/src/host/full/android.ts?read`, import.meta.url), `
      export let granted = "READ";
      export const grant = name => { granted = name; };
      const dispose = { close() {}, [Symbol.dispose]() {} };
      const resolver = { ...dispose, query: () => ({ moveToFirst: () => false, close_() {}, ...dispose, getColumnIndex: () => 0 }) };
      export const application = () => ({});
      export const hasPermission = name => name.includes(granted);
      export const permissionAsked = () => false, requestPermissions = async () => {};
      export class Context { getContentResolver() { return resolver; } }
      export const ArrayList = {}, ContentValues = {}, ContentUris = {}, ContentProviderOperation = {}, TimeZone = {}, Uri = { parse: () => ({ ...dispose }) };
    `);
    assert.deepEqual(await host[list](0, 1), [], pkg);
    fixture.grant("WRITE");
    await assert.rejects(host[list](0, 1), { code: "PERMISSION_DENIED" }, pkg);
  }
});
