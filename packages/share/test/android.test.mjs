// @lapisui/share on Android.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { commonMimeType, sendExtras, shareable } from "../src/host/android-map.ts";
import { afterPrefix, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eshare";
const NEXT = "/data/local/tmp/lith-share-next"; // the program waits for this file
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("a payload maps onto the SEND extras and commonMimeType covers multiple files", () => {
  assert.deepEqual(sendExtras({ text: "t", url: "https://e.com/x" }), { text: "t\nhttps://e.com/x", title: undefined, fileCount: 0 });
  assert.deepEqual(sendExtras({ title: "T" }), { text: undefined, title: "T", fileCount: 0 });
  assert.deepEqual(sendExtras({ files: [{}] }), { text: undefined, title: undefined, fileCount: 1 });
  assert.throws(() => sendExtras({}), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => sendExtras({ url: "nope" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual([shareable(undefined), shareable({ text: "x" }), shareable({}), shareable({ files: [{}] })], [true, true, false, true]);
  assert.equal(commonMimeType(["image/png", "image/png"]), "image/png");
  assert.equal(commonMimeType(["image/png", "image/jpeg"]), "image/*");
  assert.equal(commonMimeType(["image/png", "text/plain"]), "*/*");
});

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

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("prepare closes Java FileOutputStream before releasing JNI handle when write throws", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    export const calls = [];
    const out = {
      writeByteArray() { throw new Error("disk full"); },
      close_() { calls.push("close_"); },
      async close() { calls.push("close"); },
    };
    export const FileOutputStream = { init: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", async close() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const applicationContext = () => ({});
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  const source = {
    name: "a.txt",
    mimeType: "text/plain",
    async openStream() {
      return new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); },
      });
    },
  };
  await assert.rejects(host.prepare({ files: [source] }), /disk full/);
  assert.deepEqual(fixture.calls, ["close_", "close", "revoke"]);

  fixture.calls.length = 0;
  const [branch, sibling] = new ReadableStream({
    start(c) { c.enqueue(new Uint8Array([1])); },
  }).tee();
  try {
    const failed = host.prepare({ files: [{ ...source, openStream: async () => branch }] });
    await assert.rejects(Promise.race([failed, new Promise(resolve => setImmediate(resolve))]), /disk full/);
    assert.deepEqual(fixture.calls, ["close_", "close", "revoke"], "cleanup does not wait for the other tee branch");
    assert.equal(branch.locked, false);
  } finally {
    await sibling.cancel();
  }
});

test("prepare does not mask write error when close_() throws, but propagates close_() error on normal exit", async () => {
  const { host: h1, fixture: f1 } = await androidHost(new URL("../src/host/android.ts?test=r2-mask", import.meta.url), `
    export const calls = [];
    const out = {
      writeByteArray() { throw new Error("original write fail"); },
      close_() { calls.push("close_"); throw new Error("close fail"); },
      async close() { calls.push("close"); },
    };
    export const FileOutputStream = { init: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", async close() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const applicationContext = () => ({});
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  const source = {
    name: "a.txt",
    mimeType: "text/plain",
    async openStream() {
      return new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); },
      });
    },
  };
  await assert.rejects(h1.prepare({ files: [source] }), /original write fail/);
  assert.deepEqual(f1.calls, ["close_", "close", "revoke"]);

  const { host: h2, fixture: f2 } = await androidHost(new URL("../src/host/android.ts?test=r2-close-throw", import.meta.url), `
    export const calls = [];
    const out = {
      writeByteArray() {},
      close_() { calls.push("close_"); throw new Error("close fail"); },
      async close() { calls.push("close"); },
    };
    export const FileOutputStream = { init: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", async close() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const applicationContext = () => ({});
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  await assert.rejects(h2.prepare({ files: [source] }), /close fail/);
  assert.deepEqual(f2.calls, ["close_", "close", "revoke"]);
});

test("files that were not handed over are deleted, and a mail draft does not stand in for them", async () => {
  let cancelled = 0;
  const file = () => ({ name: "a.txt", mimeType: "text/plain", openStream: async () => new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1)); if (globalThis.__lithOnce) c.close(); }, cancel() { cancelled++; } }) });
  const load = (tag, write, start) => androidHost(new URL("../src/host/android.ts?" + tag, import.meta.url), `
    export const calls = [];
    export const live = new Set(), sweeps = [];
    const handle = () => {
      const h = { async close() { live.delete(h); } };
      live.add(h);
      return h;
    };
    const intent = () => Object.assign(handle(), { setType: handle, putExtraStringParcelable: handle, putParcelableArrayListExtra: handle, putExtraStringString: handle, addFlags: handle, setData() { calls.push("mail"); return handle(); } });
    export const FileOutputStream = { init: () => ({ writeByteArray() { ${write} }, close_() {}, async close() {} }) };
    export const LapisFileProvider = { expireShared() { sweeps.push(calls.length); }, prepareStage: () => { calls.push("stage"); return { getName: () => "a.txt", async close() {} }; }, uriForStage: handle, revoke() { calls.push("revoke"); } };
    export const applicationContext = () => ({ getContentResolver: () => undefined, startActivity() { calls.push("start"); ${start} } });
    export const ClipData = {}, ClipData_Item = {}, Intent = { initString: intent, createChooser: intent }, Uri = { parse: handle };
  `);
  globalThis.__lithOnce = true;
  const none = `throw new Error("android.content.ActivityNotFoundException: No Activity found");`;
  const { host, fixture } = await load("none", "", none);
  await assert.rejects(host.share({ files: [file()], fallback: "email" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.calls.splice(0), ["stage", "start", "revoke"]);
  await assert.rejects(host.share({ files: [file()], url: "no url" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.calls.splice(0), []);
  await assert.rejects(host.share({ text: "x", fallback: "email" }), /ActivityNotFound/);
  assert.deepEqual(fixture.calls.splice(0), ["start", "mail", "start"]);
  assert.equal(fixture.live.size, 0, "no intent handles after failed chooser and mail");

  const works = await load("works", "", "");
  assert.equal((await works.host.share({ files: [file()] })).status, "submitted");
  assert.deepEqual(works.fixture.calls, ["stage", "start"], "the application that got it may still read");
  assert.equal(works.fixture.live.size, 0);
  const batch = { files: [file(), file(), file()], title: "batch", text: "notes" };
  const prepared = await works.host.prepare(batch);
  await works.host.share(prepared);
  assert.equal(works.fixture.live.size, 3, "only the prepared URIs remain");
  await prepared.close();
  await works.host.share(batch);
  assert.deepEqual(works.fixture.sweeps, [0, 2, 6], "one sweep before each payload's first file");
  assert.equal(works.fixture.live.size, 0, "all fluent returns and URIs released");

  globalThis.__lithOnce = false;
  const full = await load("full", `throw new Error("disk full");`, "");
  await assert.rejects(full.host.share({ files: [file()] }), /disk full/);
  assert.deepEqual([full.fixture.calls, cancelled], [["stage", "revoke"], 1]);
});
