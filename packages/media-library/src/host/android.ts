// Android: @lapisui/media-library main entry: MediaStore IS_PENDING=1 -> stream write -> IS_PENDING=0.
// Zero runtime permissions on Android 10+ (API 29+); cleans up orphan pending draft on failure.
import type * as Contract from "../contract.d.ts";
import { closeOwned, PlatformError } from "@lapisui/capability-types";
import { ContentValues, Uri } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";

const IMAGES_URI = "content://media/external/images/media";
const VIDEO_URI = "content://media/external/video/media";

function collectionOf(mimeType: string): { uri: string; baseDir: string } {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith("video/")) return { uri: VIDEO_URI, baseDir: "Movies" };
  if (lower.startsWith("image/")) return { uri: IMAGES_URI, baseDir: "Pictures" };
  throw new PlatformError("UNSUPPORTED_OPTION", `media-library only supports image/* or video/*, got ${mimeType}`);
}

function sanitizeAlbum(album: string): string {
  const cleaned = album.trim();
  if (!cleaned || cleaned === "." || cleaned === ".." || /[\\/:*?"<>|]/.test(cleaned)) throw new PlatformError("UNSUPPORTED_OPTION", "invalid album name");
  return cleaned;
}

export const saveToLibrary: typeof Contract.saveToLibrary = async (source, options) => {
  const app = applicationContext();
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const { uri: colStr, baseDir } = collectionOf(source.mimeType);
  const relPath = options?.album ? `${baseDir}/${sanitizeAlbum(options.album)}` : baseDir;
  const colUri = Uri.parse(colStr);
  if (colUri === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  const values = ContentValues.init();
  let inserted: Uri | undefined;
  try {
    values.putStringString("_display_name", source.name || "media");
    values.putStringString("mime_type", source.mimeType);
    values.putStringString("relative_path", relPath);
    values.putStringInteger("is_pending", 1);
    inserted = cr.insert(colUri, values);
    if (inserted === undefined) throw new PlatformError("INTERNAL", "MediaStore insert returned null");

    const out = cr.openOutputStream(inserted);
    if (out === undefined) throw new PlatformError("INTERNAL", "MediaStore openOutputStream returned null");
    try {
      const stream = await source.openStream();
      const reader = stream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.byteLength > 0) out.writeByteArray(value);
        }
        out.flush();
      } catch (e) {
        reader.cancel(e).catch(() => {}); // the source may hold a file open until it is read or cancelled
        throw e;
      } finally {
        reader.releaseLock();
      }
    } finally {
      closeOwned(out);
    }

    const publish = ContentValues.init();
    try {
      publish.putStringInteger("is_pending", 0);
      if (cr.update(inserted, publish, undefined, undefined) !== 1) throw new PlatformError("INTERNAL", "MediaStore did not publish the media");
    } finally {
      void publish.close();
    }
  } catch (e) {
    if (inserted !== undefined) {
      try { cr.delete_(inserted, undefined, undefined); } catch { /* best-effort cleanup of pending draft */ }
    }
    throw e;
  } finally {
    if (inserted !== undefined) void inserted.close();
    void values.close();
    void colUri.close();
    void cr.close();
  }
};
