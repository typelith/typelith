// Process-wide runtime permission queueing and Worker termination recovery on Android (end to end on the emulator).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, findUiCenter, installAndStart, shell, skipReason, stopApp, waitLog } from "../test-support/e2e.mjs";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const skip = skipReason();

test("runtime permission requests queue across isolates and recover when a Worker terminates", { skip }, async () => {
  const id = "dev.typelith.e2eperms";
  const permsPkg = JSON.stringify({
    name: "e2e-perms",
    version: "0.0.0",
    type: "module",
    exports: { ".": "./index.ts" },
    lith: {
      android: {
        ".": {
          permissions: [
            "android.permission.RECORD_AUDIO",
            "android.permission.CAMERA",
            "android.permission.READ_CONTACTS",
            "android.permission.READ_CALENDAR",
          ],
        },
      },
    },
  });
  const app = await buildApk({
    pkgDir: PKG,
    mainTs: join(PKG, "test/android/perms-main.ts"),
    appId: id,
    name: "E2EPerms",
    mode: "release",
    extraFiles: {
      // the package exists only here, so the program that is checked with the others does not name it
      "perms-worker.ts": `import { E2E_PERMS } from "e2e-perms";\nvoid E2E_PERMS;\n` + readFileSync(join(PKG, "test/android/perms-worker.ts"), "utf8"),
      "node_modules/e2e-perms/package.json": permsPkg,
      "node_modules/e2e-perms/index.ts": "export const E2E_PERMS = 1;\n",
    },
  });
  const allowBtn = /<node[^>]*resource-id="com\.android\.permissioncontroller:id\/permission_allow(?:_foreground_only)?_button"[^>]*>/;
  const tapPermissionDialog = (keyword, label) => {
    const prompt = findUiCenter(new RegExp(`<node[^>]*text="[^"]*${keyword}[^"]*"[^>]*>`, "i"), 15);
    assert.ok(prompt, `${label} dialog appeared`);
    const btn = findUiCenter(allowBtn, 10);
    assert.ok(btn, `${label} Allow button appeared`);
    shell("input", "tap", String(btn.x), String(btn.y));
  };
  try {
    installAndStart(app.apk, id, {
      before: () => {
        for (const p of ["RECORD_AUDIO", "CAMERA", "READ_CONTACTS", "READ_CALENDAR"]) {
          adb("shell", "pm", "revoke", id, "android.permission." + p);
        }
        shell("wm", "dismiss-keyguard");
      },
    });
    // Wait until w1 (active) and w2 (queued) are terminated while w1's audio dialog is open.
    waitLog(ls => ls.includes("armed") || undefined, "armed", { seconds: 20 });
    tapPermissionDialog("audio", "Worker 1 audio");
    tapPermissionDialog("contacts", "Worker 3 contacts");
    tapPermissionDialog("calendar", "Main calendar");
    const res = JSON.parse(waitLog(afterPrefix("result "), "result", { seconds: 20 }));
    assert.deepEqual(res, {
      w3: "ok",
      main: "ok",
      hasW2: false,
      askedW2: false,
      hasW3: true,
      hasMain: true,
    });
    assert.doesNotMatch(adb("logcat", "-d", "-b", "crash").stdout, new RegExp(id));
  } finally {
    stopApp(id);
    app.cleanup();
  }
});
