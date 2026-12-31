// The frames of errors in an application, whose program is a library and not the executable. Its bytes are read from the APK, where the
// library lies unpacked, or from the file that Android unpacked it to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { buildApk, installAndStart, logLines, skipReason, stopApp, waitLog } from "../../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(import.meta.dirname, "../.."), APP = "dev.typelith.e2estacks";

for (const mode of ["dev", "release"]) {
  test(`errors name the functions and lines they come from (${mode})`, { skip: skipReason() }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/stacks-main.ts"), appId: APP, name: "E2EStacks", mode });
    try {
      installAndStart(built.apk, APP);
      waitLog(lines => lines.includes("done") || undefined, "its last line");
      assert.deepEqual(logLines(), ["sync: inner 13", "after await: leaf 16, async mid 19, async chain 22", "second await: leaf 16, async mid 19, async chain 23", "after a timer: fails 27, async chain 24", "done"]);
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
