// @lapisui/share on Android.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eshare";
const NEXT = "/data/local/tmp/lith-share-next"; // the program waits for this file
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK opens the system chooser for text and FileProvider files through @lapisui/share (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/share-main.ts"), appId: APP, name: "E2EShare", mode });
    try {
      installAndStart(built.apk, APP, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); shell("rm", "-f", NEXT); } });
      assert.equal(waitLog(afterPrefix("can "), "can"), JSON.stringify({ none: true, text: true, empty: false, files: true }));
      assert.equal(waitLog(afterPrefix("refused "), "refused"), JSON.stringify({ empty: "UNSUPPORTED_OPTION", badUrl: "UNSUPPORTED_OPTION" }));
      assert.equal(waitLog(afterPrefix("shared "), "shared"), JSON.stringify({ status: "submitted", channel: "sheet", target: null }));
      // ground truth, from the platform: ActivityTaskManager has the system chooser in front, and its UI (uiautomator) previews the
      // exact title and text the app handed to ACTION_SEND
      let resumed = "", ui = "";
      for (let i = 0; i < 20 && !ui.includes("content_preview_text"); i++) {
        shell("sleep", "1");
        resumed = /ResumedActivity: ActivityRecord\{[^}]*\}/.exec(shell("dumpsys", "activity", "activities"))?.[0] ?? "";
        shell("uiautomator", "dump", "/sdcard/ui.xml");
        ui = shell("cat", "/sdcard/ui.xml");
      }
      assert.match(resumed, /com\.android\.intentresolver\/\.Chooser/, "the system chooser is in front");
      const field = (id) => {
        const m = new RegExp(`text="([^"]*)" resource-id="android:id/${id}"`).exec(ui);
        return m?.[1].replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      };
      assert.equal(field("content_preview_title"), "lith e2e title");
      assert.equal(field("content_preview_text"), "lith e2e text ✓\nhttps://example.com/share?a=1");
      assert.match(ui, /text="Sharing text"/, "the chooser classified the payload as text/plain");

      // The program shares the file when the chooser of the text is gone.
      shell("input", "keyevent", "KEYCODE_BACK");
      until(() => !/ResumedActivity: .*Chooser/.test(shell("dumpsys", "activity", "activities")) || undefined, "the chooser of the text is closed");
      shell("touch", NEXT);
      assert.equal(waitLog(afterPrefix("shared_file "), "shared_file"), JSON.stringify({ status: "submitted", channel: "sheet", target: null }));
      let fileResumed = "", fileUi = "";
      for (let i = 0; i < 20 && !fileUi.includes("lith-note.txt"); i++) {
        shell("sleep", "1");
        fileResumed = /ResumedActivity: ActivityRecord\{[^}]*\}/.exec(shell("dumpsys", "activity", "activities"))?.[0] ?? "";
        shell("uiautomator", "dump", "/sdcard/ui-file.xml");
        fileUi = shell("cat", "/sdcard/ui-file.xml");
      }
      assert.match(fileResumed, /com\.android\.intentresolver\/\.Chooser/, "the system chooser is in front for the file share");
      assert.match(fileUi, /lith-note\.txt/, "the system chooser queried LapisFileProvider DISPLAY_NAME and previews lith-note.txt");
      if (mode === "dev") {
        const staged = shell("run-as", APP, "find", "cache/lith-shared", "-name", "lith-note.txt");
        assert.match(staged, /lith-note\.txt/, "staged file lives under cache/lith-shared/ after share() returned");
      }
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_BACK");
      shell("input", "keyevent", "KEYCODE_HOME");
      shell("rm", "-f", NEXT);
      stopApp(APP);
      built.cleanup();
    }
  });
}
