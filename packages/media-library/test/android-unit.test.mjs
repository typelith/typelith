// @lapisui/media-library on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

/** saveToLibrary over a MediaStore whose publishing update changes `rows` rows and whose stream takes `room` writes. */
const library = (tag, { rows = 1, room = 9 }) => androidHost(new URL(`../src/host/android.ts?${tag}`, import.meta.url), `
  export const calls = [];
  const close = async () => {};
  let room = ${room};
  const resolver = { close, insert: () => ({ close }), delete_() { calls.push("delete"); return 1; }, update() { calls.push("publish"); return ${rows}; },
    openOutputStream: () => ({ close, close_() {}, flush() {}, writeByteArray() { if (room-- === 0) throw new Error("no space left"); } }) };
  export const applicationContext = () => ({ getContentResolver: () => resolver }), Uri = { parse: () => ({ close }) };
  export const ContentValues = { init: () => ({ close, putStringString() {}, putStringInteger() {} }) };
`);
const picture = (cancelled) => ({ name: "a.png", mimeType: "image/png", openStream: async () => new ReadableStream({
  pull(c) { c.enqueue(new Uint8Array(4)); if (++cancelled.pulled === 3) c.close(); }, cancel(reason) { cancelled.reason = reason; } }, { highWaterMark: 0 }) });

test("a picture that MediaStore did not publish is not reported as saved", async () => {
  const { host, fixture } = await library("unpublished", { rows: 0 });
  await assert.rejects(host.saveToLibrary(picture({ pulled: 0 })), { code: "INTERNAL" });
  assert.deepEqual(fixture.calls, ["publish", "delete"]);
  const good = await library("published", {});
  await good.host.saveToLibrary(picture({ pulled: 0 }));
  assert.deepEqual(good.fixture.calls, ["publish"]);
});

test("a write that fails cancels the source and is what the caller hears", async () => {
  const { host, fixture } = await library("full", { room: 1 });
  const source = { pulled: 0 };
  await assert.rejects(host.saveToLibrary(picture(source)), /no space left/);
  assert.match(String(source.reason), /no space left/);
  assert.deepEqual(fixture.calls, ["delete"]);
});

const manage = tag => androidHost(new URL(`../src/host/manage/android.ts?${tag}`, import.meta.url), `
  export const state = { rows: [], queries: [], grants: ["android.permission.READ_MEDIA_IMAGES"], asked: [], originals: [] };
  export const manageApplicationContext = () => ({ checkSelfPermission: name => state.grants.includes(name) ? 0 : -1 });
  export const Build_VERSION = { SDK_INT: () => 35 };
  export const LapisHost = {
    permissionAsked: () => false,
    requestRuntimePermissions(names, done) { state.asked.push(names); done(); return true; },
  };
  export const Uri = { parse: path => ({ path, async close() {} }) };
  export const ContentUris = { withAppendedId: (base, id) => Uri.parse(base.path + "/" + id) };
  export const LapisDocument = {};
  export const LapisMedia = {
    deleteRow(app, uri, done) { state.removed = uri.path; done(undefined, state.kept ? "USER_CANCELLED" : undefined, "kept"); },
    query(app, id, added, limit, done) {
      state.queries.push([id, added, limit]);
      done(new TextEncoder().encode(JSON.stringify(state.rows)));
    },
    original(uri) { state.originals.push(uri.path); return Uri.parse(uri.path + "?requireOriginal=1"); },
  };
`);

test("one mixed page per call, tied dates and 64-bit ids survive the cursor", async () => {
  const { host, fixture: { state } } = await manage("pages");
  const photo = ["9007199254740995", "12", 1, "雪\t.png", "image/png", 5000000000, 101, 12345, "9007199254740999"];
  const film = ["9007199254740993", "12", 3, "a.mp4", "video/mp4", 8, 99, null, null];
  const last = ["3", "10", 1, "last.jpg", "image/jpeg", 4, 70, 123, "0"];
  state.rows = [photo, film, last];
  const first = await host.listAssets({ limit: 2 });
  assert.deepEqual(first.items, [
    { id: "image:" + photo[0], name: photo[3], kind: "image", mimeType: "image/png", size: 5000000000,
      modifiedMs: 101000, takenMs: 12345, version: photo[8], pairedVideo: null },
    { id: "video:" + film[0], name: "a.mp4", kind: "video", mimeType: "video/mp4", size: 8,
      modifiedMs: 99000, takenMs: null, version: "99:8", pairedVideo: null },
  ]);
  assert.equal(typeof first.next, "string");
  state.rows = [last];
  const second = await host.listAssets({ limit: 2, after: first.next });
  assert.equal(second.next, null);
  assert.equal(second.items[0].id, "image:3");
  await host.listAssets();
  assert.deepEqual(state.queries, [[-1n, -1n, 3], [9007199254740993n, 12n, 3], [-1n, -1n, 501]]);
  for (const after of ["!", btoa("12:3 OR 1"), btoa("12:9223372036854775808")])
    await assert.rejects(host.listAssets({ after }), { code: "UNSUPPORTED_OPTION" });
  for (const limit of [0, -1, 1.2, Infinity, 2147483647]) await assert.rejects(host.listAssets({ limit }), RangeError);
  assert.equal(state.queries.length, 3);
  assert.deepEqual(await host.assetInfo("image:3"), second.items[0]);
  assert.deepEqual(state.queries.at(-1), [3n, -1n, 1]);
  assert.equal(await host.assetInfo("video:3"), null);
  state.rows = [];
  assert.equal(await host.assetInfo("image:3"), null);
});

test("deleting asks through LapisMedia, and keeping the media is USER_CANCELLED", async () => {
  const { host, fixture: { state } } = await manage("delete");
  await host.deleteAsset("image:42");
  assert.equal(state.removed, "content://media/external/images/media/42");
  state.kept = true;
  await assert.rejects(host.deleteAsset("image:42"), { code: "USER_CANCELLED" });
});

test("an album name the file system cannot hold is refused, not changed", async () => {
  const { host } = await library("album", {});
  await assert.rejects(host.saveToLibrary(picture({ pulled: 0 }), { album: "2024/夏" }), { code: "UNSUPPORTED_OPTION" });
});

test("location controls the original URI independently of library access", async () => {
  const { host, fixture: { state } } = await manage("location");
  const location = "android.permission.ACCESS_MEDIA_LOCATION";
  state.rows = [["42", "9", 1, "a.jpg", "image/jpeg", 7, 33, null, "10"]];
  assert.equal(await host.getPermission(), "granted");
  assert.equal(await host.requestPermission(), "granted");
  assert.deepEqual(state.asked[0], ["android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED", location]);
  const redacted = await host.openAsset("image:42");
  assert.equal(redacted.original, false);
  assert.deepEqual(state.originals, []);
  await redacted.close();
  state.grants.push(location);
  const original = await host.openAsset("image:42");
  assert.equal(original.original, true);
  assert.deepEqual(state.originals, ["content://media/external/images/media/42"]);
  await original.close();
  state.grants = [location];
  assert.equal(await host.getPermission(), "prompt");
  await assert.rejects(host.listAssets(), { code: "PERMISSION_DENIED" });
});
