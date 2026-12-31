// @lapisui/picker on Android: dev/release E2E on the real Android emulator
// driving real DocumentsUI (ACTION_OPEN_DOCUMENT / ACTION_CREATE_DOCUMENT) and Android 15 Photo Picker (ACTION_PICK_IMAGES).
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2epicker";
const skip = skipReason();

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
