// E2E program for @lapisui/picker on Android (SAF openFiles + cancel + saveFile + Photo Picker pickMedia).
import { openFiles, pickMedia, saveFile } from "@lapisui/picker";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<string> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  // 1. openFiles: user selects lith-pick-e2e.txt in DocumentsUI
  logLine("open_start");
  const sel = await openFiles({ types: [{ accept: { "text/plain": [".txt"] } }] });
  const file = sel.files[0];
  let text = "";
  let tooLarge = "";
  let asFileRes: unknown = "unset";
  if (file !== undefined) {
    const bytes = await file.readBytes(4096);
    text = new TextDecoder().decode(bytes);
    tooLarge = await code(() => file.readBytes(4));
    const picked = await file.asFile();
    if (picked === null) throw new Error("Downloads document is not seekable");
    asFileRes = {
      size: picked.size, middle: await picked.slice(7, 11).text(),
      stream: await new Response(picked.stream()).text(),
    };
    await new Blob(["saved back ✓"]).stream().pipeTo(await file.createWritable());
    logLine("edited " + JSON.stringify({ size: file.size, text: new TextDecoder().decode(await file.readBytes(4096)) }));
  }
  logLine("opened " + JSON.stringify({ count: sel.files.length, name: file?.name ?? null, mime: file?.mimeType ?? null, text, tooLarge, asFile: asFileRes }));
  await sel.close();

  // 2. openFiles cancel -> empty selection
  logLine("cancel_start");
  const cancelled = await openFiles();
  logLine("cancelled " + JSON.stringify({ count: cancelled.files.length }));
  await cancelled.close();

  // 3. saveFile: user confirms Save in DocumentsUI -> writes UTF-8 payload
  logLine("save_start");
  const saved = await saveFile({ suggestedName: "lith-saved-e2e.txt", types: [{ accept: { "text/plain": [".txt"] } }] });
  if (saved !== null) {
    const w = saved.writable.getWriter();
    await w.write(new TextEncoder().encode("saved by lith picker ✓"));
    await w.close();
    await saved.close();
    logLine("saved " + JSON.stringify({ name: saved.name }));
  } else {
    logLine("saved null");
  }

  // The user picks an existing document; the program gives up after the first bytes
  logLine("abandon_start");
  const old = await saveFile({ suggestedName: "unused.txt", types: [{ accept: { "text/plain": [".txt"] } }] });
  if (old !== null) {
    const w = old.writable.getWriter();
    await w.write(new TextEncoder().encode("half"));
    await w.abort(new Error("the program failed"));
    await old.close();
    logLine("abandoned " + old.name);
  }

  // 4. pickMedia: opens Android 13+ Photo Picker (ACTION_PICK_IMAGES)
  logLine("media_start");
  const media = await pickMedia({ mediaTypes: ["image"], maxItems: 1 });
  const img = media.files[0];
  const imgLen = img !== undefined ? (await img.readBytes(65536)).byteLength : 0;
  logLine("media " + JSON.stringify({ count: media.files.length, mime: img?.mimeType ?? null, len: imgLen }));
  await media.close();

  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
