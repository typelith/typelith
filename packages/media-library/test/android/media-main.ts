// E2E program for @lapisui/media-library (0-perm saveToLibrary + failed-stream orphan cleanup) and /manage (list/open/delete).
import { saveToLibrary } from "@lapisui/media-library";
import { type AssetInfo, assetInfo, deleteAsset, getPermission, listAssets, openAsset } from "@lapisui/media-library/manage";
import type { Source } from "@lapisui/capability-types";
import { logLine } from "../../../bindgen-android/test-support/log.js";

// Real 1x1 red PNG (69 bytes)
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

async function main(): Promise<void> {
  const permBefore = await getPermission();
  logLine("perm_before " + JSON.stringify(permBefore));

  // 1. Zero-permission saveToLibrary into Pictures/LithE2E
  const prefix = "lith-e2e-pixel-" + Date.now() + "-";
  const okSource = (name: string): Source => ({
    name,
    mimeType: "image/png",
    size: PNG_BYTES.byteLength,
    replay: "reopen",
    async openStream() {
      return new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(new Uint8Array(PNG_BYTES)); c.close(); },
      });
    },
  });
  for (let i = 0; i < 3; i++) {
    await saveToLibrary(okSource(prefix + i + ".png"), { album: "LithE2E" });
  }

  // 2. Failing stream must clean up its pending draft (no orphan row left in MediaStore)
  const badSource: Source = {
    name: "lith-e2e-orphan.png",
    mimeType: "image/png",
    size: 10,
    replay: "once",
    async openStream() {
      return new ReadableStream<Uint8Array>({
        pull(c) { c.error(new Error("simulated stream failure")); },
      });
    },
  };
  let failedCaught = false;
  try { await saveToLibrary(badSource, { album: "LithE2E" }); } catch { failedCaught = true; }
  logLine("saved " + JSON.stringify({ prefix, failedCaught }));

  // 3. Wait for test harness to grant READ_MEDIA_IMAGES, then list -> open -> read -> delete
  logLine("awaiting_manage_grant");
  let permAfter = permBefore;
  for (let i = 0; i < 60; i++) {
    permAfter = await getPermission();
    if (permAfter === "granted") break;
    await new Promise<void>(r => setTimeout(r, 250));
  }
  const assets: AssetInfo[] = [];
  const counts: number[] = [];
  let page = await listAssets({ limit: 2 });
  for (;;) {
    counts.push(page.items.length);
    for (const item of page.items) if (item.name.startsWith(prefix)) assets.push(item);
    if (page.next === null || assets.length >= 3) break;
    page = await listAssets({ limit: 2, after: page.next });
  }
  const matchedId = assets[0]!.id;
  const lookup = await assetInfo(matchedId);
  const asset = await openAsset(matchedId);
  try {
    const data = await readAll(await asset.openStream());
    const file = await asset.asFile();
    if (file === null) throw new Error("no file for saved asset");
    const slice = await file.slice(12, 16).text();
    const bytesEqual = data.byteLength === PNG_BYTES.byteLength && data.every((b, idx) => b === PNG_BYTES[idx]);
    logLine("opened " + JSON.stringify({ permAfter, counts, assets, lookup, matchedId, matchedBytes: data.byteLength,
      bytesEqual, original: asset.original, slice }));
  } finally {
    await asset.close();
  }
  for (const item of assets) await deleteAsset(item.id);
  const remaining = await listAssets();
  const gone = !remaining.items.some(item => item.id === matchedId) && (await assetInfo(matchedId)) === null;
  logLine("deleted " + JSON.stringify({ gone }));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
