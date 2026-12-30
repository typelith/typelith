// @lapisui/media-library + /manage on Android: drift checks + dev/release E2E against real MediaStore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { adb, afterPrefix, apiLevel, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2emedialib";
const skip = skipReason() || (apiLevel < 33 && "NOT RUN: granting READ_MEDIA_IMAGES requires API 33 or higher");
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-manage.sh", stem: "android-manage" });

for (const mode of ["dev", "release"]) {
  test(`a lith APK saves, reads and deletes MediaStore assets through @lapisui/media-library (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/media-main.ts"), appId: APP, name: "E2EMediaLib", mode });
    try {
      installAndStart(built.apk, APP, {
        before: () => {
          adb("shell", "pm", "revoke", APP, "android.permission.ACCESS_MEDIA_LOCATION");
          adb("shell", "pm", "revoke", APP, "android.permission.READ_MEDIA_IMAGES");
          adb("shell", "pm", "revoke", APP, "android.permission.READ_MEDIA_VIDEO");
          adb("shell", "pm", "revoke", APP, "android.permission.READ_MEDIA_VISUAL_USER_SELECTED");
        },
      });
      assert.equal(JSON.parse(waitLog(afterPrefix("perm_before "), "perm_before")), "prompt");
      const saved = JSON.parse(waitLog(afterPrefix("saved "), "saved"));
      assert.equal(saved.failedCaught, true);

      // Ground truth in MediaStore: published image exists in Pictures/LithE2E, and no orphan pending draft exists
      const q = shell("content", "query", "--uri", "content://media/external/images/media", "--projection", "_id:_display_name:relative_path:is_pending");
      assert.match(q, /lith-e2e-pixel/, `MediaStore contains lith-e2e-pixel (${q})`);
      assert.match(q, /Pictures\/LithE2E/, `MediaStore relative_path is Pictures/LithE2E (${q})`);
      assert.doesNotMatch(q, /lith-e2e-orphan/, `failing stream cleaned up orphan draft (${q})`);

      waitLog(ls => ls.includes("awaiting_manage_grant") || undefined, "awaiting_manage_grant");
      const listing = shell("content", "query", "--uri", "content://media/external/images/media",
        "--projection", "_id:date_added:_display_name:mime_type:_size:date_modified:datetaken:generation_modified");
      const expected = listing.split("\n").filter(line => line.includes(saved.prefix)).map(line =>
        Object.fromEntries(line.slice(line.indexOf("_id=")).split(", ").map(field => field.split("="))));
      assert.equal(expected.length, 3, listing);
      expected.sort((a, b) => Number(b.date_added) - Number(a.date_added) || Number(BigInt(b._id) - BigInt(a._id)));
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.ACCESS_MEDIA_LOCATION").status, 0);
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.READ_MEDIA_IMAGES").status, 0);
      const opened = JSON.parse(waitLog(afterPrefix("opened "), "opened"));
      assert.equal(opened.permAfter, "granted");
      assert.ok(opened.matchedId.startsWith("image:"), `matchedId=${opened.matchedId}`);
      assert.equal(opened.matchedBytes, 69);
      assert.equal(opened.bytesEqual, true);
      assert.equal(opened.original, true);
      assert.equal(opened.slice, "IHDR");
      assert.ok(opened.counts.length >= 2);
      assert.ok(opened.counts.slice(0, -1).every(count => count === 2));
      assert.ok([1, 2].includes(opened.counts.at(-1)));
      assert.deepEqual(opened.assets, expected.map(row => ({
        id: "image:" + row._id, kind: "image", name: row._display_name, mimeType: row.mime_type,
        size: Number(row._size), modifiedMs: Number(row.date_modified) * 1000,
        takenMs: row.datetaken === "NULL" ? null : Number(row.datetaken), version: row.generation_modified, pairedVideo: null,
      })));
      assert.deepEqual(opened.lookup, opened.assets[0]);

      const deleted = JSON.parse(waitLog(afterPrefix("deleted "), "deleted"));
      assert.equal(deleted.gone, true);
      waitLog(ls => ls.includes("done") || undefined, "done");

      const qAfter = shell("content", "query", "--uri", "content://media/external/images/media", "--projection", "_id:_display_name");
      assert.doesNotMatch(qAfter, /lith-e2e-pixel/, "deleteAsset removed the row from MediaStore");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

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

// The firmware's LapisMedia on a plain JVM, over a MediaStore that refuses to delete another application's row.
const javac = process.env.JAVAC ?? "javac";
const noJdk = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

const FAKES = {
  "android/app/Activity": "public class Activity { public static final int RESULT_OK = -1; }",
  "android/app/PendingIntent": "public class PendingIntent { public android.content.IntentSender getIntentSender() { return new android.content.IntentSender(\"29\"); } }",
  "android/app/RemoteAction": "public class RemoteAction { public PendingIntent getActionIntent() { return new PendingIntent(); } }",
  "android/app/RecoverableSecurityException": "public class RecoverableSecurityException extends SecurityException { public RemoteAction getUserAction() { return new RemoteAction(); } }",
  "android/content/IntentSender": "public class IntentSender { public final String from; public IntentSender(String from) { this.from = from; } }",
  "android/content/Context": "public class Context { public final ContentResolver resolver = new ContentResolver(); public ContentResolver getContentResolver() { return resolver; } }",
  "android/content/ContentResolver": `public class ContentResolver {
      public static final String QUERY_ARG_SQL_SELECTION = "s", QUERY_ARG_SQL_SELECTION_ARGS = "a", QUERY_ARG_SQL_SORT_ORDER = "o", QUERY_ARG_LIMIT = "l";
      public boolean granted; public int deletes;
      public int delete(android.net.Uri uri, String where, String[] args) {
        if (!granted) { if (android.os.Build.VERSION.SDK_INT >= 30) throw new SecurityException("not yours"); throw new android.app.RecoverableSecurityException(); }
        deletes++; return 1; }
      public android.database.Cursor query(android.net.Uri u, String[] c, android.os.Bundle b, Object signal) { return null; } }`,
  "android/database/Cursor": "public interface Cursor extends AutoCloseable { boolean moveToNext(); boolean isNull(int c); String getString(int c); int getInt(int c); long getLong(int c); void close(); }",
  "android/net/Uri": "public class Uri {}",
  "android/os/Build": "public class Build { public static class VERSION { public static int SDK_INT; } }",
  "android/os/Bundle": "public class Bundle { public void putStringArray(String k, String[] v) {} public void putString(String k, String v) {} public void putInt(String k, int v) {} }",
  "android/provider/MediaStore": `public class MediaStore {
      public static android.net.Uri setRequireOriginal(android.net.Uri u) { return u; }
      public static boolean broken;
      public static android.app.PendingIntent createDeleteRequest(android.content.ContentResolver r, java.util.Collection<android.net.Uri> u) {
        if (broken) throw new IllegalArgumentException("no such item");
        return new android.app.PendingIntent(); }
      public static class Files { public static android.net.Uri getContentUri(String v) { return null; } } }`,
  "org/json/JSONArray": "public class JSONArray { public JSONArray put(Object o) { return this; } public JSONArray put(int i) { return this; } public JSONArray put(long i) { return this; } public int length() { return 0; } }",
  "lith/lapis/LapisDocument": "public class LapisDocument { public interface Callback { void onResult(byte[] chunk, String code, String message); } static final java.util.concurrent.Executor IO = Runnable::run; }",
  "lith/lapis/LapisHost": `public class LapisHost {
      public interface ActivityResultCallback { void onResult(int code, Object data, String error); }
      static ActivityResultCallback asked;
      static boolean launchSenderForResult(android.content.IntentSender s, ActivityResultCallback c) { asked = c; return true; } }`,
  "lith/lapis/MediaMain": `public class MediaMain {
      public static void main(String[] args) {
        for (int sdk : new int[] {29, 35}) for (boolean agree : new boolean[] {false, true}) {
          android.os.Build.VERSION.SDK_INT = sdk;
          android.content.Context app = new android.content.Context();
          String[] answer = {"none"};
          LapisHost.asked = null;
          LapisMedia.deleteRow(app, new android.net.Uri(), (chunk, code, message) -> answer[0] = String.valueOf(code));
          app.resolver.granted = agree;
          LapisHost.asked.onResult(agree ? -1 : 0, null, null);
          System.out.println(sdk + " " + agree + " " + answer[0] + " " + app.resolver.deletes);
        }
        // the question itself cannot be made: the caller still gets its one answer
        android.provider.MediaStore.broken = true;
        java.util.List<String> answers = new java.util.ArrayList<>();
        LapisMedia.deleteRow(new android.content.Context(), new android.net.Uri(), (chunk, code, message) -> answers.add(code));
        System.out.println("broken " + answers);
      } }`,
};

test("another application's media is deleted only after the system's question", { skip: noJdk }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-media-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sources = Object.entries(FAKES).map(([name, body]) => {
    const file = join(dir, name + ".java");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `package ${dirname(name).replaceAll("/", ".")};\n${body}\n`);
    return file;
  });
  const built = spawnSync(javac, ["-d", join(dir, "out"), ...sources, join(PKG, "../../crates/lapis-host/android/lith/lapis/LapisMedia.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", join(dir, "out"), "lith.lapis.MediaMain"], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split("\n"), [
    "29 false USER_CANCELLED 0", "29 true null 1",
    // from API 30 the system deletes what the user agreed to
    "35 false USER_CANCELLED 0", "35 true null 0",
    "broken [INTERNAL]",
  ]);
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
