// Android: @lapisui/media-library main entry over `jni` of `lith:ffi`:
// MediaStore IS_PENDING=1 -> stream write -> IS_PENDING=0.
// Zero runtime permissions on Android 10+ (API 29+); cleans up orphan pending draft on failure.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { eachChunk, PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { ContentValues, Context, Uri } from "../gen/android.gen.js";

const IMAGES_URI = "content://media/external/images/media";
const VIDEO_URI = "content://media/external/video/media";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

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

export const save: typeof Contract.save = async (source, options) => {
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const { uri: colStr, baseDir } = collectionOf(source.mimeType);
    const relPath = options?.album ? `${baseDir}/${sanitizeAlbum(options.album)}` : baseDir;
    using colUri = Uri.parse(colStr);
    if (colUri === null) throw new PlatformError("INTERNAL");
    using values = ContentValues.create();
    let inserted: Uri | null = null;
    try {
      values.put("_display_name", source.name || "media");
      values.put("mime_type", source.mimeType);
      values.put("relative_path", relPath);
      values.putStringInteger("is_pending", 1);
      inserted = await cr.insert(colUri, values);
      if (inserted === null) throw new PlatformError("INTERNAL", "MediaStore insert returned null");

      {
        using out = await cr.openOutputStream(inserted);
        if (out === null) throw new PlatformError("INTERNAL", "MediaStore openOutputStream returned null");
        let failed = false;
        try {
          await eachChunk(await source.openStream(), chunk => out.write(chunk));
          await out.flush();
        } catch (e) {
          failed = true;
          throw e;
        } finally {
          if (failed) { try { await out.close_(); } catch {} } else await out.close_();
        }
      }

      {
        using publish = ContentValues.create();
        publish.putStringInteger("is_pending", 0);
        if ((await cr.update(inserted, publish, null, null)) !== 1) throw new PlatformError("INTERNAL", "MediaStore did not publish the media");
      }
    } catch (e) {
      if (inserted !== null) {
        try { await cr.delete_(inserted, null, null); } catch { /* best-effort cleanup of pending draft */ }
      }
      throw e;
    } finally {
      inserted?.close();
    }
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
};
