// @lapisui/media-library + /manage on Android: dev/release E2E against real MediaStore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, afterPrefix, apiLevel, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2emedialib";
const skip = skipReason() || (apiLevel < 33 && "NOT RUN: granting READ_MEDIA_IMAGES requires API 33 or higher");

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
