// @lapisui/picker on Android: unit tests + drift check + dev/release E2E on the real Android emulator
// driving real DocumentsUI (ACTION_OPEN_DOCUMENT / ACTION_CREATE_DOCUMENT) and Android 15 Photo Picker (ACTION_PICK_IMAGES).
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { mediaIntentSpec, mimeTypesOf } from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2epicker";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("MIME extraction and Photo Picker vs SAF selection", () => {
  assert.deepEqual(mimeTypesOf([{ accept: { "text/plain": [".txt"], "image/png": [".png"] } }]), ["text/plain", "image/png"]);
  assert.deepEqual(mimeTypesOf(undefined), []);
  const pp = mediaIntentSpec({ mediaTypes: ["image"], maxItems: 3 }, 35);
  assert.equal(pp.photoPicker, true);
  assert.equal(pp.action, "android.provider.action.PICK_IMAGES");
  assert.equal(pp.mimeType, "image/*");
  const saf = mediaIntentSpec({ mediaTypes: ["image", "audio"], maxItems: 2 }, 35);
  assert.equal(saf.photoPicker, false);
  assert.equal(saf.action, "android.intent.action.OPEN_DOCUMENT");
  const old = mediaIntentSpec({ mediaTypes: ["image"] }, 29);
  assert.equal(old.photoPicker, false);
  assert.throws(() => mediaIntentSpec({ maxItems: 0 }, 35), { code: "UNSUPPORTED_OPTION" });
});

function findUiCenter(pattern, tries = 18) {
  for (let i = 0; i < tries; i++) {
    shell("uiautomator", "dump", "/sdcard/ui.xml");
    const ui = shell("cat", "/sdcard/ui.xml");
    const m = pattern.exec(ui);
    if (m) {
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(m[0]);
      if (b) return { x: Math.round((Number(b[1]) + Number(b[3])) / 2), y: Math.round((Number(b[2]) + Number(b[4])) / 2), ui };
    }
    shell("sleep", "0.5");
  }
  return null;
}

/**
 * The system's file dialog opens where the user last was, and what its "Recent" lists may only be read: to Downloads. Each step is taken on a
 * screen that has come to rest, because the drawer slides over a list whose entries a late tap would open.
 */
function goToDownloads() {
  const center = (ui, node) => {
    const at = new RegExp(`<node[^>]*${node}[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(ui)?.slice(1).map(Number);
    return at && [(at[0] + at[2]) >> 1, (at[1] + at[3]) >> 1];
  };
  let last = "";
  for (let i = 0; i < 40; i++) {
    shell("uiautomator", "dump", "/sdcard/ui.xml");
    const ui = shell("cat", "/sdcard/ui.xml"), rests = ui === last;
    last = ui;
    if (!rests) continue;
    const downloads = center(ui, `text="Downloads"`);
    if (downloads && !ui.includes(`text="Recent"`)) return;
    const next = downloads ?? center(ui, `content-desc="Show roots"`);
    if (next) adb("shell", "input", "tap", ...next.map(String));
    if (next) last = "";
  }
  assert.fail(`DocumentsUI does not come to Downloads: ${last}`);
}

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

for (const mode of ["dev", "release"]) {
  test(`a lith APK drives real DocumentsUI and Photo Picker through @lapisui/picker (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/picker-main.ts"), appId: APP, name: "E2EPicker", mode });
    const txtName = `lith-pick-${mode}-${Date.now()}.txt`;
    const imgName = `lith-img-${mode}-${Date.now()}.png`;
    let txtUri = "", imgUri = "";
    try {
      // Seed real Downloads text file + Pictures PNG via MediaStore so DocumentsUI & Photo Picker show them immediately
      adb("shell", "content", "insert", "--uri", "content://media/external/downloads", "--bind", `_display_name:s:${txtName}`, "--bind", "mime_type:s:text/plain", "--bind", "relative_path:s:Download/");
      const qTxt = shell("content", "query", "--uri", "content://media/external/downloads", "--projection", "_id:_display_name");
      const txtId = new RegExp(`_id=(\\d+), _display_name=${txtName.replace(/\./g, "\\.")}`).exec(qTxt)?.[1];
      assert.ok(txtId, `Downloads file inserted (${qTxt})`);
      txtUri = `content://media/external/downloads/${txtId}`;
      adb("shell", `printf 'picked from SAF ✓' | content write --uri '${txtUri}'`);

      adb("shell", "content", "insert", "--uri", "content://media/external/images/media", "--bind", `_display_name:s:${imgName}`, "--bind", "mime_type:s:image/png", "--bind", "relative_path:s:Pictures/");
      const qImg = shell("content", "query", "--uri", "content://media/external/images/media", "--projection", "_id:_display_name");
      const imgId = new RegExp(`_id=(\\d+), _display_name=${imgName.replace(/\./g, "\\.")}`).exec(qImg)?.[1];
      assert.ok(imgId, `Pictures image inserted (${qImg})`);
      imgUri = `content://media/external/images/media/${imgId}`;
      adb("shell", `echo '${PNG_1X1_B64}' | base64 -d | content write --uri '${imgUri}'`);

      installAndStart(built.apk, APP, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });

      // 1. openFiles: DocumentsUI opens -> locate and tap our seeded file
      waitLog(ls => ls.includes("open_start") || undefined, "open_start");
      goToDownloads();
      const fileNode = findUiCenter(new RegExp(`<node[^>]*text="${txtName.replace(/\./g, "\\.")}"[^>]*>`), 20);
      assert.ok(fileNode, `DocumentsUI displayed ${txtName}`);
      adb("shell", "input", "tap", String(fileNode.x), String(fileNode.y));
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("edited "), "edited")), { size: 14, text: "saved back ✓" });
      assert.equal(shell("content", "read", "--uri", txtUri), "saved back ✓", "the picked document itself has the new content");
      const opened = JSON.parse(waitLog(afterPrefix("opened "), "opened"));
      assert.deepEqual(opened, { count: 1, name: txtName, mime: "text/plain", text: "picked from SAF ✓", tooLarge: "TOO_LARGE",
        asFile: { size: 19, middle: "from", stream: "picked from SAF ✓" } });

      // 2. openFiles cancel via Back
      waitLog(ls => ls.includes("cancel_start") || undefined, "cancel_start");
      let inDocs = false;
      for (let i = 0; i < 15 && !inDocs; i++) {
        inDocs = /documentsui/i.test(shell("dumpsys", "activity", "activities"));
        if (!inDocs) shell("sleep", "0.5");
      }
      assert.ok(inDocs, "DocumentsUI opened for second openFiles");
      shell("input", "keyevent", "KEYCODE_BACK");
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("cancelled "), "cancelled")), { count: 0 });

      // 3. saveFile: DocumentsUI Create Document -> tap SAVE button
      waitLog(ls => ls.includes("save_start") || undefined, "save_start");
      const saveBtn = findUiCenter(/<node[^>]*text="SAVE"[^>]*>|<node[^>]*text="Save"[^>]*>/i, 20);
      assert.ok(saveBtn, "DocumentsUI Save button appeared");
      adb("shell", "input", "tap", String(saveBtn.x), String(saveBtn.y));
      const saved = JSON.parse(waitLog(afterPrefix("saved "), "saved"));
      assert.ok(saved && saved.name.startsWith("lith-saved-e2e"), `saveFile returned saved name (${JSON.stringify(saved)})`);
      const qSaved = shell("content", "query", "--uri", "content://media/external/downloads", "--projection", "_id:_display_name");
      const savedMatch = new RegExp(`_id=(\\d+), _display_name=${saved.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(qSaved);
      assert.ok(savedMatch, `the saved document is in Downloads (${qSaved})`);
      const content = shell("content", "read", "--uri", `content://media/external/downloads/${savedMatch[1]}`);
      adb("shell", "content", "delete", "--uri", `content://media/external/downloads/${savedMatch[1]}`);
      assert.equal(content, "saved by lith picker ✓", "saved SAF document contains exact written bytes");

      // An existing document keeps its content when the save is abandoned half-way
      waitLog(ls => ls.includes("abandon_start") || undefined, "abandon_start");
      const old = findUiCenter(new RegExp(`<node[^>]*text="${txtName.replace(/\./g, "\.")}"[^>]*>`), 20);
      assert.ok(old, `the save dialog lists ${txtName}`);
      adb("shell", "input", "tap", String(old.x), String(old.y));
      const again = findUiCenter(/<node[^>]*text="Save"[^>]*>/i, 20);
      adb("shell", "input", "tap", String(again.x), String(again.y));
      const overwrite = findUiCenter(/<node[^>]*text="OK"[^>]*>/i, 20);
      assert.ok(overwrite, "DocumentsUI asks before overwriting");
      adb("shell", "input", "tap", String(overwrite.x), String(overwrite.y));
      assert.equal(waitLog(afterPrefix("abandoned "), "abandoned"), txtName);
      assert.equal(shell("content", "read", "--uri", txtUri), "saved back ✓");

      // 4. pickMedia: Android 15 Photo Picker (ACTION_PICK_IMAGES) opens -> select first photo tile
      waitLog(ls => ls.includes("media_start") || undefined, "media_start");
      let inPhotoPicker = false;
      for (let i = 0; i < 15 && !inPhotoPicker; i++) {
        const act = shell("dumpsys", "activity", "activities");
        inPhotoPicker = /photopicker|PhotoPicker|documentsui/i.test(act);
        if (!inPhotoPicker) shell("sleep", "0.5");
      }
      assert.ok(inPhotoPicker, "Android Photo Picker opened for pickMedia");
      // Tap a photo thumbnail (content-desc starting with "Photo taken on" or icon_thumbnail / grid item)
      const photoNode = findUiCenter(/<node[^>]*content-desc="Photo[^"]*"[^>]*>|<node[^>]*resource-id="[^"]*icon_thumbnail"[^>]*>/i, 12);
      assert.ok(photoNode, "the picker shows the seeded photo");
      adb("shell", "input", "tap", String(photoNode.x), String(photoNode.y));
      const media = JSON.parse(waitLog(afterPrefix("media "), "media"));
      assert.equal(media.count, 1);
      assert.match(media.mime ?? "", /^image\//);
      assert.ok(media.len > 0);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      if (txtUri) adb("shell", "content", "delete", "--uri", txtUri);
      if (imgUri) adb("shell", "content", "delete", "--uri", imgUri);
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(APP);
      built.cleanup();
    }
  });
}

import { androidHost, cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("Cursor closes before releasing the JNI handle on read failure", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/android.ts", import.meta.url), "read");
  await assert.rejects(host.openFiles(), /read/);
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

// The provider's streams are only reachable through LapisDocument; `opened` counts the ones opened directly, on the UI worker.
let hosts = 0;
const documentHost = () => androidHost(new URL(`../src/host/android.ts?document=${hosts++}`, import.meta.url), `
  export const calls = [], pending = [];
  export let opened = 0, flags = 0;
  export const documentFlags = { value: 7n };
  const stream = { write() {}, writeByteArray() {}, flush() {}, close_() {}, close: async () => {} };
  const cursor = { moveToFirst: () => true, getColumnIndex: () => 0, isNull: () => false, getLong: () => documentFlags.value, getString: () => "old.txt", close_() {}, async close() {} };
  const uri = { close: async () => {}, getLastPathSegment: () => "old.txt", toString: () => "content://old" };
  const resolver = { close: async () => {}, getType: () => "text/plain", query: () => cursor,
    openInputStream() { opened++; return stream; }, openOutputStreamUriString() { opened++; return stream; } };
  const intent = { close: async () => {}, getData: () => uri, getClipData() {}, addCategory() {}, setType() {}, addFlags(f) { flags = f; }, putExtraStringString() {}, putExtraStringBoolean() {}, putExtraStringInt() {} };
  export const applicationContext = () => ({ getContentResolver: () => resolver });
  export const Intent = { initString: () => intent }, Build_VERSION = { SDK_INT: () => 35 }, DocumentsContract = {};
  export const LapisHost = { launchIntentForResult(i, cb) { cb(-1, intent); return true; } };
  export const LapisFileProvider = { readChunk: () => undefined };
  export const LapisDocument = { at: () => ({
    open(done) { calls.push("open"); pending.push(done); }, read(n, done) { calls.push("read"); pending.push(done); }, release() { calls.push("release"); },
    write(b) { calls.push("write " + b.length); if (b.length === 13) throw new Error("disk full"); }, commit(done) { calls.push("commit"); pending.push(done); }, discard() { calls.push("discard"); },
    close: async () => { calls.push("close"); } }) };
`);

test("a save that is abandoned or fails half-way never touches the document", async () => {
  const { host, fixture } = await documentHost();
  for (const abandon of [f => f.writable.abort(), f => f.close(), f => f.writable.getWriter().abort(new Error("full"))]) {
    const saved = await host.saveFile();
    await abandon(saved);
  }
  assert.equal(fixture.opened, 0, "the document was opened for writing before the save was complete");
  assert.deepEqual(fixture.calls, ["discard", "close", "discard", "close", "discard", "close"]);
  fixture.calls.length = 0;
  const saved = await host.saveFile(), writer = saved.writable.getWriter();
  await writer.write(new Uint8Array(3));
  const closing = writer.close();
  await new Promise(r => setImmediate(r));
  fixture.pending.shift()(undefined, "PERMISSION_DENIED", "read only");
  await assert.rejects(closing, { code: "PERMISSION_DENIED" });
  assert.deepEqual(fixture.calls, ["write 3", "commit", "close"]);
  fixture.calls.length = 0;
  const failing = (await host.saveFile()).writable.getWriter();
  await assert.rejects(failing.write(new Uint8Array(13)), /disk full/);
  assert.deepEqual(fixture.calls, ["write 13", "discard", "close"]);
});

test("a picked file is opened and read off the UI worker", async () => {
  const { host, fixture } = await documentHost();
  const { files: [file] } = await host.openFiles();
  const reading = file.readBytes(16);
  for (const [chunk, code] of [[undefined], [new Uint8Array([1, 2])], [undefined]]) {
    await new Promise(r => setImmediate(r));
    fixture.pending.shift()?.(chunk, code);
  }
  assert.deepEqual([...await reading], [1, 2]);
  assert.equal(fixture.opened, 0, "the provider was called on the UI worker");
  assert.deepEqual(fixture.calls, ["open", "read", "read", "release", "close"]);
});

test("a picked file is saved back through its document, and only where the user allowed writing", async () => {
  const { host, fixture } = await documentHost();
  const { files: [file], close } = await host.openFiles();
  assert.equal(fixture.flags & 2, 2, "the picker is asked for a write grant");
  const writer = (await file.createWritable()).getWriter();
  await writer.write(new Uint8Array(3));
  await writer.write(new Uint8Array(2));
  const saving = writer.close();
  await new Promise(r => setImmediate(r));
  fixture.pending.shift()();
  await saving;
  assert.equal(file.size, 5);
  assert.deepEqual(fixture.calls, ["write 3", "write 2", "commit", "close"]);
  fixture.calls.length = 0;
  const unfinished = (await file.createWritable()).getWriter();
  await unfinished.write(new Uint8Array(1));
  await close.call({ files: [file] });
  assert.deepEqual(fixture.calls, ["write 1", "discard", "close"], "closing the lease gives the save up");
  await assert.rejects(unfinished.close(), { code: "INTERNAL" });
  await assert.rejects(file.createWritable(), { code: "INTERNAL" });
  const { files: [photo] } = await host.pickMedia({ mediaTypes: ["image"] });
  await assert.rejects(photo.createWritable(), { code: "PERMISSION_DENIED" });
  fixture.documentFlags.value = 1n; // the provider: this one cannot be written
  const { files: [fixed] } = await host.openFiles();
  await assert.rejects(fixed.createWritable(), { code: "PERMISSION_DENIED" });
});

test("every URI of an answer is released once, also those over the limit and those of a choice that fails (IP-09)", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?uris", import.meta.url), `
    export const state = { items: 3, failItem: -1, failMeta: -1, taken: [], released: [] };
    const thing = { async close() {}, addCategory() {}, setType() {}, addFlags() {}, putExtraStringStringArray() {}, putExtraStringBoolean() {} };
    const uri = i => { state.taken.push(i); return { id: i, getLastPathSegment: () => "f" + i, close() { state.released.push(i); return Promise.resolve(); } }; };
    const clip = { getItemCount: () => state.items, async close() {}, getItemAt: i => { if (i === state.failItem) throw new Error("item"); return { getUri: () => i === state.textItem ? undefined : uri(i), async close() {} }; } };
    const answer = { getClipData: () => clip, getData: () => undefined, async close() {} };
    const resolver = { async close() {}, getType: u => { if (u.id === state.failMeta) throw new Error("meta"); return "image/png"; }, query: () => undefined };
    export const applicationContext = () => ({ getContentResolver: () => resolver });
    export const LapisHost = { launchIntentForResult(intent, done) { done(-1, answer); return true; } };
    export const Intent = { initString: () => thing }, Build_VERSION = { SDK_INT: () => 31 }, DocumentsContract = {}, LapisDocument = {};
  `);
  const { state } = fixture;
  const run = async work => { state.taken = []; state.released = []; await work(); assert.deepEqual(state.released, state.taken); return state.taken.length; };
  assert.equal(await run(async () => {
    const chosen = await host.pickMedia({ maxItems: 2 });
    assert.equal(chosen.files.length, 2);
    await chosen.close();
    await chosen.close();
  }), 2, "three chosen, two allowed");
  state.textItem = 0;
  state.failItem = 2;
  assert.equal(await run(async () => {
    const chosen = await host.pickMedia({ maxItems: 1 });
    assert.deepEqual(chosen.files.map(f => f.name), ["f1"]);
    await chosen.close();
  }), 1, "text does not count toward the URI limit");
  state.textItem = -1;
  state.failItem = 1;
  assert.equal(await run(() => assert.rejects(host.openFiles({ multiple: true }), /item/)), 1);
  state.failItem = -1;
  state.failMeta = 1;
  assert.equal(await run(() => assert.rejects(host.openFiles({ multiple: true }), /meta/)), 3);
});
