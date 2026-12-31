// @lapisui/contacts + /full on Android: dev/release E2E against real ContactsProvider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2econtacts";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK performs ContactsContract CRUD and launches the contact picker through @lapisui/contacts (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/contacts-main.ts"), appId: APP, name: "E2EContacts", mode });
    try {
      installAndStart(built.apk, APP, {
        before: () => {
          adb("shell", "pm", "revoke", APP, "android.permission.READ_CONTACTS");
          adb("shell", "pm", "revoke", APP, "android.permission.WRITE_CONTACTS");
        },
      });
      const before = JSON.parse(waitLog(afterPrefix("before "), "before"));
      assert.deepEqual(before, { perm: "prompt", listDenied: "PERMISSION_DENIED" });

      waitLog(ls => ls.includes("awaiting_grant") || undefined, "awaiting_grant");
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.READ_CONTACTS").status, 0);
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.WRITE_CONTACTS").status, 0);

      const created = JSON.parse(waitLog(afterPrefix("created "), "created"));
      assert.ok(created.id.length > 0);
      assert.equal(created.displayName, "Ada Lovelace");

      const listed = JSON.parse(waitLog(afterPrefix("listed "), "listed"));
      assert.deepEqual(listed, { id: created.id, displayName: "Ada Lovelace", phones: ["+15550101"], emails: ["ada@lith.dev"] });

      const updated = JSON.parse(waitLog(afterPrefix("updated "), "updated"));
      assert.deepEqual(updated, { id: created.id, displayName: "Ada Byron", phones: ["+15550202"], emails: ["byron@lith.dev"] });

      const deleted = JSON.parse(waitLog(afterPrefix("deleted "), "deleted"));
      assert.equal(deleted.gone, true);

      // Verify ContactsProvider is clean after delete
      const q = shell("content", "query", "--uri", "content://com.android.contacts/contacts", "--projection", "_id:display_name");
      assert.doesNotMatch(q, /Ada Byron/, "deleted contact removed from ContactsProvider");

      // Verify pickContact launches real Contacts picker Activity, then cancel with BACK
      waitLog(ls => ls.includes("launching_pick") || undefined, "launching_pick");
      let sawPicker = false;
      for (let i = 0; i < 20 && !sawPicker; i++) {
        sawPicker = /ResumedActivity[:=].*com\.android\.contacts/.test(shell("dumpsys", "activity", "activities")); // BACK goes to the one in front
        if (!sawPicker) shell("sleep", "0.5");
      }
      assert.ok(sawPicker, "com.android.contacts picker Activity launched");
      shell("input", "keyevent", "KEYCODE_BACK");
      assert.equal(JSON.parse(waitLog(afterPrefix("picked "), "picked")), null);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(APP);
      built.cleanup();
    }
  });
}
