// @lapisui/media-library on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

/** save over a MediaStore whose publishing update changes `rows` rows and whose stream takes `room` writes. */
const library = (tag, { rows = 1, room = 9 }) => androidHost(new URL(`../src/host/android.ts?${tag}`, import.meta.url), `
  export const calls = [];
  const dispose = () => ({ close() {}, [Symbol.dispose]() {} });
  let room = ${room};
  const resolver = {
    close() {}, [Symbol.dispose]() {},
    async insert() { return dispose(); },
    async delete_() { calls.push("delete"); return 1; },
    async update() { calls.push("publish"); return ${rows}; },
    async openOutputStream() {
      return {
        close() {}, [Symbol.dispose]() {},
        async close_() {}, async flush() {},
        async write() { if (room-- === 0) throw new Error("no space left"); },
      };
    },
  };
  export class Context {
    constructor(app) { this._app = app; }
    getContentResolver() { return this._app.getContentResolver(); }
  }
  export const application = () => ({ getContentResolver: () => resolver });
  export const Uri = { parse: () => dispose() };
  export const ContentValues = { create: () => ({ ...dispose(), put() {}, putStringInteger() {} }) };
`);
const picture = (cancelled) => ({ name: "a.png", mimeType: "image/png", openStream: async () => new ReadableStream({
  pull(c) { c.enqueue(new Uint8Array(4)); if (++cancelled.pulled === 3) c.close(); }, cancel(reason) { cancelled.reason = reason; } }, { highWaterMark: 0 }) });

test("a picture that MediaStore did not publish is not reported as saved", async () => {
  const { host, fixture } = await library("unpublished", { rows: 0 });
  await assert.rejects(host.save(picture({ pulled: 0 })), { code: "INTERNAL" });
  assert.deepEqual(fixture.calls, ["publish", "delete"]);
  const good = await library("published", {});
  await good.host.save(picture({ pulled: 0 }));
  assert.deepEqual(good.fixture.calls, ["publish"]);
});

test("a write that fails cancels the source and is what the caller hears", async () => {
  const { host, fixture } = await library("full", { room: 1 });
  const source = { pulled: 0 };
  await assert.rejects(host.save(picture(source)), /no space left/);
  assert.match(String(source.reason), /no space left/);
  assert.deepEqual(fixture.calls, ["delete"]);
});

test("an album name the file system cannot hold is refused, not changed", async () => {
  const { host } = await library("album", {});
  await assert.rejects(host.save(picture({ pulled: 0 }), { album: "2024/夏" }), { code: "UNSUPPORTED_OPTION" });
});

const manage = tag => androidHost(new URL(`../src/host/manage/android.ts?${tag}`, import.meta.url), `
  import { jni } from "lith:ffi";
  export const state = {
    sdk: 35,
    rows: [],
    queries: [],
    grants: ["android.permission.READ_MEDIA_IMAGES"],
    asked: [],
    originals: [],
    deletedUris: [],
    deleteBehavior: "ok", // "ok" | "needs-consent" | "broken-consent"
    consentResult: -1,
    deletes: 0,
  };
  const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  export const hasPermission = name => state.grants.includes(name);
  export const permissionAsked = () => false;
  export const requestPermissions = async (names) => { state.asked.push(names); };
  export const activity = () => dispose();
  export const launchSenderForResult = async () => {
    const code = state.consentResult;
    if (code === -1) state.deleteBehavior = "ok";
    return { resultCode: code, data: null };
  };
  export const Build_VERSION = { get SDK_INT() { return state.sdk; } };
  export const Uri = { parse: path => dispose({ path }) };
  export const ContentUris = { withAppendedId: (base, id) => Uri.parse(base.path + "/" + id) };
  export const Bundle = {
    create() {
      const map = new Map();
      return dispose({
        map,
        putString(k, v) { map.set(k, v); },
        putStringArray(k, v) { map.set(k, v); },
        putInt(k, v) { map.set(k, v); },
      });
    },
  };
  export const ContentResolver = {
    QUERY_ARG_SQL_SELECTION: "s",
    QUERY_ARG_SQL_SELECTION_ARGS: "a",
    QUERY_ARG_SQL_SORT_ORDER: "o",
    QUERY_ARG_LIMIT: "l",
  };
  export const MediaStore_Files = { getContentUri: vol => Uri.parse("content://media/" + vol + "/file") };
  export const MediaStore = {
    setRequireOriginal(uri) { state.originals.push(uri.path); return Uri.parse(uri.path + "?requireOriginal=1"); },
  };
  export const Collections = { singletonList: item => dispose({ item }) };
  export class PendingIntent {
    constructor(obj) { this._obj = obj; }
    getIntentSender() { return dispose({ sender: "ok" }); }
    close() {}
    [Symbol.dispose]() {}
  }
  export class RecoverableSecurityException {
    constructor(obj) { this._obj = obj; }
    getUserAction() { return dispose({ getActionIntent: () => new PendingIntent({}) }); }
    close() {}
    [Symbol.dispose]() {}
  }
  export const LapisDocument = {};
  export const LapisDocument_Callback = {};
  const resolver = {
    close() {}, [Symbol.dispose]() {},
    async query(_uri, _cols, args) {
      const selArgs = args.map.get("a") ?? [];
      const limit = args.map.get("l");
      const id = selArgs.length === 3 ? BigInt(selArgs[2]) : selArgs.length === 1 ? BigInt(selArgs[0]) : -1n;
      const added = selArgs.length === 3 ? BigInt(selArgs[0]) : -1n;
      state.queries.push([id, added, limit]);
      let idx = -1;
      const rows = state.rows;
      return dispose({
        moveToNext() { return ++idx < rows.length; },
        isNull(col) { return rows[idx][col] === null; },
        getString(col) { return rows[idx][col]; },
        getInt(col) { return rows[idx][col]; },
        getLong(col) { return BigInt(rows[idx][col]); },
        close_() {},
      });
    },
    async delete_(uri) {
      state.deletedUris.push(uri.path);
      if (state.deleteBehavior === "ok") { state.deletes++; return 1; }
      if (state.sdk >= 30) throw new jni.JavaException("java.lang.SecurityException", "not yours");
      throw new jni.JavaException("android.app.RecoverableSecurityException", "need consent", "", {
        as: () => ({}),
      });
    },
  };
  export class Context {
    constructor(app) { this._app = app; }
    getContentResolver() { return this._app.getContentResolver(); }
  }
  export const application = () => ({ getContentResolver: () => resolver });
`);

test("one mixed page per call, tied dates and 64-bit ids survive the cursor", async () => {
  const { host, fixture: { state } } = await manage("pages");
  const photo = ["9007199254740995", "12", 1, "雪\t.png", "image/png", 5000000000, 101, 12345, "9007199254740999"];
  const film = ["9007199254740993", "12", 3, "a.mp4", "video/mp4", 8, 99, null, null];
  const last = ["3", "10", 1, "last.jpg", "image/jpeg", 4, 70, 123, "0"];
  state.rows = [photo, film, last];
  const first = await host.list({ limit: 2 });
  assert.deepEqual(first.items, [
    { id: "image:" + photo[0], name: photo[3], kind: "image", mimeType: "image/png", size: 5000000000,
      modifiedMs: 101000, takenMs: 12345, version: photo[8], pairedVideo: null },
    { id: "video:" + film[0], name: "a.mp4", kind: "video", mimeType: "video/mp4", size: 8,
      modifiedMs: 99000, takenMs: null, version: "99:8", pairedVideo: null },
  ]);
  assert.equal(typeof first.next, "string");
  state.rows = [last];
  const second = await host.list({ limit: 2, after: first.next });
  assert.equal(second.next, null);
  assert.equal(second.items[0].id, "image:3");
  await host.list();
  assert.deepEqual(state.queries, [[-1n, -1n, 3], [9007199254740993n, 12n, 3], [-1n, -1n, 501]]);
  for (const after of ["!", btoa("12:3 OR 1"), btoa("12:9223372036854775808")])
    await assert.rejects(host.list({ after }), { code: "UNSUPPORTED_OPTION" });
  for (const limit of [0, -1, 1.2, Infinity, 2147483647]) await assert.rejects(host.list({ limit }), RangeError);
  assert.equal(state.queries.length, 3);
  assert.deepEqual(await host.info("image:3"), second.items[0]);
  assert.deepEqual(state.queries.at(-1), [3n, -1n, 1]);
  assert.equal(await host.info("video:3"), null);
  state.rows = [];
  assert.equal(await host.info("image:3"), null);
});

test("another application's media is deleted only after the system's consent (API 29 and 30+)", async () => {
  const { host, fixture: { state } } = await manage("delete-consent");
  const prevMock = globalThis.__lithJniShim;
  let brokenConsent = false;
  globalThis.__lithJniShim = {
    classObject: cls => ({ cls }),
    method: (cls, name) => cls === "java.lang.Class" && name === "isInstance"
      ? (target, _obj) => target.cls === "java.lang.SecurityException"
      : undefined,
    staticMethod: (cls, name) => cls === "android.provider.MediaStore" && name === "createDeleteRequest"
      ? () => {
          if (brokenConsent) throw new Error("no such item");
          return {};
        }
      : undefined,
  };
  try {
    // Direct delete succeeds
    await host.remove("image:42");
    assert.equal(state.deletedUris.at(-1), "content://media/external/images/media/42");
    assert.equal(state.deletes, 1);

    // API 29: RecoverableSecurityException -> cancel => USER_CANCELLED, 0 deletes; agree => retries delete (1 delete)
    for (const [sdk, agree, wantErr, wantDeletes] of [
      [29, false, "USER_CANCELLED", 0],
      [29, true, null, 1],
      // From API 30 the system deletes what the user agreed to without a second delete call
      [35, false, "USER_CANCELLED", 0],
      [35, true, null, 0],
    ]) {
      state.sdk = sdk;
      state.grants = sdk >= 33 ? ["android.permission.READ_MEDIA_IMAGES"] : ["android.permission.READ_EXTERNAL_STORAGE"];
      state.deletes = 0;
      state.deleteBehavior = "needs-consent";
      state.consentResult = agree ? -1 : 0;
      if (wantErr) await assert.rejects(host.remove("image:42"), { code: wantErr });
      else await host.remove("image:42");
      assert.equal(state.deletes, wantDeletes, `sdk=${sdk} agree=${agree}`);
    }

    // Consent creation fails -> INTERNAL
    state.sdk = 35;
    state.deleteBehavior = "needs-consent";
    brokenConsent = true;
    await assert.rejects(host.remove("image:42"), { code: "INTERNAL" });
  } finally {
    globalThis.__lithJniShim = prevMock;
  }
});

test("location controls the original URI independently of library access", async () => {
  const { host, fixture: { state } } = await manage("location");
  const location = "android.permission.ACCESS_MEDIA_LOCATION";
  state.rows = [["42", "9", 1, "a.jpg", "image/jpeg", 7, 33, null, "10"]];
  assert.equal(await host.permission.get(), "granted");
  assert.equal(await host.permission.request(), "granted");
  assert.deepEqual(state.asked[0], ["android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED", location]);
  const redacted = await host.open("image:42");
  assert.equal(redacted.original, false);
  assert.deepEqual(state.originals, []);
  await redacted.close();
  state.grants.push(location);
  const original = await host.open("image:42");
  assert.equal(original.original, true);
  assert.deepEqual(state.originals, ["content://media/external/images/media/42"]);
  await original.close();
  state.grants = [location];
  assert.equal(await host.permission.get(), "prompt");
  await assert.rejects(host.list(), { code: "PERMISSION_DENIED" });
});
