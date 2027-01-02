// @lapisui/media-library + /manage on Android: dev/release E2E against real MediaStore.
import { test } from "node:test";
import assert from "node:assert/strict";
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
      assert.doesNotMatch(qAfter, /lith-e2e-pixel/, "remove removed the row from MediaStore");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
