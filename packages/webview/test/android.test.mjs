// @lapisui/webview on Android: not implemented, and it says so instead of reporting a success nobody can see.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterPrefix, buildApk, installAndStart, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ewebview";

for (const mode of ["dev", "release"]) {
  test(`createWebView reports NOT_IMPLEMENTED (${mode})`, { skip: skipReason() }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/webview-main.ts"), appId: APP, name: "E2EWebView", mode });
    try {
      installAndStart(built.apk, APP);
      assert.equal(waitLog(afterPrefix("view "), "view"), "NOT_IMPLEMENTED");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
