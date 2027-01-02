// Android @lapisui/media-library/manage over `jni` of `lith:ffi` (no LapisMedia Java helper):
// Handles Android 14+ limited visual media selection (READ_MEDIA_VISUAL_USER_SELECTED), MediaStore list/open/delete.
import { jni } from "lith:ffi";
import * as fs from "lith:fs";
import type * as Contract from "../../contract.d.ts";
import { ownBytes, PlatformError, type Bytes } from "@lapisui/capability-types";
import { activity, application, hasPermission, launchSenderForResult, permissionAsked, requestPermissions } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Build_VERSION, Bundle, Collections, ContentResolver, ContentUris, Context, type IntentSender,
  LapisDocument, LapisDocument_Callback, MediaStore, MediaStore_Files, PendingIntent,
  RecoverableSecurityException, Uri,
} from "../../gen/android-manage.gen.js";

const LOCATION = "android.permission.ACCESS_MEDIA_LOCATION";
const READ_MEDIA_IMAGES = "android.permission.READ_MEDIA_IMAGES";
const READ_MEDIA_VIDEO = "android.permission.READ_MEDIA_VIDEO";
const READ_MEDIA_VISUAL_USER_SELECTED = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED";
const READ_EXTERNAL_STORAGE = "android.permission.READ_EXTERNAL_STORAGE";
const IMAGES_URI = "content://media/external/images/media";
const VIDEO_URI = "content://media/external/video/media";
const RESULT_OK = -1; // Activity.RESULT_OK
const COLUMNS = [
  "_id", "date_added", "media_type", "_display_name", "mime_type", "_size", "date_modified", "datetaken", "generation_modified",
] as const;

// MediaStore.createDeleteRequest was added in API 30 (android.jar baseline is API 29); resolved lazily only on API 30+.
const createDeleteRequest = jni.find("android.provider.MediaStore").staticMethod("createDeleteRequest", {
  arguments: ["android.content.ContentResolver", "java.util.Collection"], return: "android.app.PendingIntent",
});

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

function requiredPermissions(): string[] {
  const sdk = Build_VERSION.SDK_INT;
  if (sdk >= 34) return [READ_MEDIA_IMAGES, READ_MEDIA_VIDEO, READ_MEDIA_VISUAL_USER_SELECTED];
  if (sdk >= 33) return [READ_MEDIA_IMAGES, READ_MEDIA_VIDEO];
  return [READ_EXTERNAL_STORAGE];
}

function checkPermissionSync(): Contract.MediaLibraryPermission {
  const sdk = Build_VERSION.SDK_INT;
  if (sdk >= 33) {
    if (hasPermission(READ_MEDIA_IMAGES) || hasPermission(READ_MEDIA_VIDEO)) return "granted";
    if (sdk >= 34 && hasPermission(READ_MEDIA_VISUAL_USER_SELECTED)) return "limited";
    return permissionAsked(READ_MEDIA_IMAGES) || permissionAsked(READ_MEDIA_VIDEO) ? "denied" : "prompt";
  }
  if (hasPermission(READ_EXTERNAL_STORAGE)) return "granted";
  return permissionAsked(READ_EXTERNAL_STORAGE) ? "denied" : "prompt";
}

function assetKey(id: string): { kind: "image" | "video"; rowId: bigint } {
  const m = /^(image|video):(\d{1,19})$/.exec(id);
  if (m === null || BigInt(m[2]!) > 9223372036854775807n) throw new PlatformError("UNSUPPORTED_OPTION", `invalid media asset id: ${id}`);
  return { kind: m[1] as "image" | "video", rowId: BigInt(m[2]!) };
}

function parseAssetId(id: string): Uri {
  const { kind, rowId } = assetKey(id);
  using base = Uri.parse(kind === "image" ? IMAGES_URI : VIDEO_URI);
  if (base === null) throw new PlatformError("INTERNAL");
  return ContentUris.withAppendedId(base, rowId);
}

export const permission: typeof Contract.permission = {
  async get() { return checkPermissionSync(); },
  async request() {
    const current = checkPermissionSync();
    if (current === "granted" && hasPermission(LOCATION)) return current;
    await requestPermissions([...requiredPermissions(), LOCATION], "request media library permission");
    return checkPermissionSync();
  },
};

export const manageSelection: typeof Contract.manageSelection = async () => {
  if (Build_VERSION.SDK_INT < 34) return checkPermissionSync();
  await requestPermissions([READ_MEDIA_IMAGES, READ_MEDIA_VIDEO, READ_MEDIA_VISUAL_USER_SELECTED], "manage media selection");
  return checkPermissionSync();
};

function requireReadable(): void {
  const p = checkPermissionSync();
  if (p !== "granted" && p !== "limited") throw new PlatformError("PERMISSION_DENIED");
}

interface MediaRow {
  readonly added: string;
  readonly rowId: string;
  readonly item: Contract.AssetInfo;
}

async function queryRows(row: bigint, added: bigint, limit: number): Promise<MediaRow[]> {
  requireReadable();
  try {
    using args = Bundle.create();
    let where = "is_pending = 0 AND media_type IN (1, 3)";
    if (added >= 0n) {
      where += " AND (date_added < ? OR (date_added = ? AND _id < ?))";
      const date = added.toString();
      args.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, [date, date, row.toString()]);
    } else if (row >= 0n) {
      where += " AND _id = ?";
      args.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, [row.toString()]);
    }
    args.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, where);
    args.putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "date_added DESC, _id DESC");
    args.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
    const columns = Build_VERSION.SDK_INT >= 30 ? [...COLUMNS] : COLUMNS.slice(0, 8);
    using filesUri = MediaStore_Files.getContentUri("external");
    if (filesUri === null) throw new PlatformError("INTERNAL", "MediaStore files URI is null");
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using cursor = await cr.query(filesUri, columns, args, null);
    if (cursor === null) throw new PlatformError("INTERNAL", "MediaStore query failed");
    const out: MediaRow[] = [];
    let failed = false;
    try {
      while (out.length < limit && cursor.moveToNext()) {
        const key = cursor.getString(0) ?? "";
        const dateAdded = cursor.getString(1) ?? "0";
        const kind = cursor.getInt(2) === 1 ? "image" : "video";
        const id = kind + ":" + key;
        const name = cursor.getString(3) ?? id;
        const mimeType = cursor.getString(4) ?? "application/octet-stream";
        const size = Number(cursor.getLong(5));
        const modified = Number(cursor.getLong(6));
        const takenMs = cursor.isNull(7) ? null : Number(cursor.getLong(7));
        const generation = columns.length === 9 ? cursor.getString(8) : null;
        out.push({
          added: dateAdded,
          rowId: key,
          item: {
            id, kind, name, mimeType, size,
            modifiedMs: modified * 1000, takenMs,
            version: generation ?? `${modified}:${size}`, pairedVideo: null,
          },
        });
      }
    } catch (e) { failed = true; throw e; } finally {
      if (failed) { try { cursor.close_(); } catch {} } else cursor.close_();
    }
    return out;
  } catch (e) {
    throw javaError(e);
  }
}

function boundary(after: string): [bigint, bigint] {
  try {
    const m = /^(\d{1,19}):(\d{1,19})$/.exec(atob(after));
    if (m !== null) {
      const added = BigInt(m[1]!), id = BigInt(m[2]!);
      if (added <= 9223372036854775807n && id <= 9223372036854775807n) return [id, added];
    }
  } catch { /* invalid base64 */ }
  throw new PlatformError("UNSUPPORTED_OPTION", "invalid media cursor");
}

export const list: typeof Contract.list = async ({ after, limit = 500 } = {}) => {
  if (!Number.isInteger(limit) || limit < 1 || limit >= 2147483647) throw new RangeError("Invalid page size");
  const [id, added] = after === undefined ? [-1n, -1n] as const : boundary(after);
  const page = await queryRows(id, added, limit + 1);
  let next: string | null = null;
  if (page.length > limit) {
    page.pop();
    const last = page[limit - 1]!;
    next = btoa(last.added + ":" + last.rowId);
  }
  return { items: page.map(r => r.item), next };
};

export const info: typeof Contract.info = async id => {
  const { kind, rowId } = assetKey(id);
  const row = (await queryRows(rowId, -1n, 1))[0];
  if (row === undefined) return null;
  return row.item.kind === kind ? row.item : null;
};

async function documentCall(start: (cb: jni.Implementation<"lith.lapis.LapisDocument$Callback">) => void): Promise<Uint8Array | null> {
  const done = Promise.withResolvers<Uint8Array | null>();
  using cb = LapisDocument_Callback.implement({
    onResult(chunk, code, message) {
      if (code === null) done.resolve(chunk);
      else done.reject(new PlatformError(code === "PERMISSION_DENIED" || code === "USER_CANCELLED" ? code : "INTERNAL", message ?? undefined));
    },
  }).ref();
  try {
    start(cb);
  } catch (e) {
    throw javaError(e);
  }
  return await done.promise;
}

async function openContentStream(document: LapisDocument, caller?: AbortSignal): Promise<ReadableStream<Bytes>> {
  const signal = caller === undefined ? undefined : AbortSignal.any([caller]);
  let open = true;
  let controller: ReadableStreamDefaultController<Bytes> | undefined;
  const aborted = Promise.withResolvers<never>();
  aborted.promise.catch(() => {});
  const abort = (): void => {
    controller?.error(signal?.reason);
    aborted.reject(signal?.reason);
    finish();
  };
  const finish = (): void => {
    if (!open) return;
    open = false;
    signal?.removeEventListener("abort", abort);
    try { document.release(); } finally { document.close(); }
  };
  try {
    signal?.addEventListener("abort", abort, { once: true });
    const opening = documentCall(cb => document.open(cb));
    opening.catch(() => {});
    await Promise.race([opening, aborted.promise]);
    signal?.throwIfAborted();
  } catch (error) {
    finish();
    throw error;
  }
  return new ReadableStream<Bytes>({
    start(c) { controller = c; },
    async pull(controller) {
      try {
        const chunk = await documentCall(cb => document.read(65536, cb));
        if (!open) return;
        if (chunk === null || chunk.byteLength === 0) {
          finish();
          controller.close();
        } else controller.enqueue(ownBytes(chunk));
      } catch (error) {
        if (!open) return;
        finish();
        throw error;
      }
    },
    cancel() { finish(); },
  });
}

class AndroidMediaAsset implements Contract.MediaAsset {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number | null;
  readonly replay = "reopen" as const;
  readonly original: boolean;
  #uri: Uri | undefined;
  #file: LapisDocument | undefined;

  constructor(item: Contract.AssetInfo, uri: Uri, original: boolean) {
    this.id = item.id;
    this.name = item.name;
    this.mimeType = item.mimeType;
    this.size = item.size;
    this.original = original;
    this.#uri = uri;
  }

  #requireUri(): Uri {
    if (this.#uri === undefined) throw new PlatformError("INTERNAL", "asset lease is closed");
    return this.#uri;
  }

  async asFile(): Promise<File | null> {
    const uri = this.#requireUri();
    const doc = this.#file ??= LapisDocument.at(application(), uri) ?? undefined;
    if (doc === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const bytes = await documentCall(cb => doc.stat(cb));
    if (this.#uri === undefined) throw new PlatformError("INTERNAL", "asset lease is closed");
    if (bytes?.byteLength !== 16) throw new PlatformError("INTERNAL", "invalid document stat");
    const stat = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = Number(stat.getBigInt64(0));
    if (size < 0) return null;
    return fs.fileFrom({
      name: this.name, type: this.mimeType, size, lastModified: Number(stat.getBigInt64(8)),
      read: async (offset, length) => {
        if (this.#uri === undefined) throw new PlatformError("INTERNAL", "asset lease is closed");
        return (await documentCall(cb => doc.readAt(BigInt(offset), length, cb))) ?? new Uint8Array(0);
      },
    });
  }

  async openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    opts?.signal?.throwIfAborted();
    const doc = LapisDocument.at(application(), this.#requireUri());
    if (doc === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    return openContentStream(doc, opts?.signal);
  }

  close(): Promise<void> {
    const uri = this.#uri;
    this.#uri = undefined;
    uri?.close();
    const doc = this.#file;
    this.#file = undefined;
    if (doc !== undefined) {
      try { doc.release(); } finally { doc.close(); }
    }
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const open: typeof Contract.open = async id => {
  const item = await info(id);
  if (item === null) throw new PlatformError("UNSUPPORTED_OPTION", `media asset not found: ${id}`);
  const original = hasPermission(LOCATION);
  const uri = parseAssetId(id);
  if (!original) return new AndroidMediaAsset(item, uri, false);
  try {
    const full = MediaStore.setRequireOriginal(uri);
    return new AndroidMediaAsset(item, full, true);
  } catch (e) {
    throw javaError(e);
  } finally {
    uri.close();
  }
};

/**
 * Deletes a row. Media another application added needs the user's consent, which the system asks for itself:
 * from API 30 it then deletes, on API 29 the consent only allows the application to.
 */
async function deleteRow(cr: ContentResolver, uri: Uri, mayAsk: boolean): Promise<void> {
  try {
    if ((await cr.delete_(uri, null, null)) > 0) return;
    throw new PlatformError("PERMISSION_DENIED", "could not delete media asset");
  } catch (e) {
    if (!(e instanceof jni.JavaException) || javaError(e).code !== "PERMISSION_DENIED") throw javaError(e);
    if (!mayAsk) throw javaError(e);
    let consent: IntentSender | null = null;
    try {
      if (Build_VERSION.SDK_INT >= 30) {
        using list = Collections.singletonList(uri);
        using pending = new PendingIntent(createDeleteRequest(cr, list));
        consent = pending.getIntentSender();
      } else if (e.name === "android.app.RecoverableSecurityException" && e.object !== undefined) {
        using rec = new RecoverableSecurityException(e.object.as("android.app.RecoverableSecurityException"));
        using action = rec.getUserAction();
        using pending = action.getActionIntent();
        consent = pending.getIntentSender();
      }
    } catch (inner) {
      throw javaError(inner);
    }
    if (consent === null) throw javaError(e);
    using _consent = consent;
    using fg = activity();
    if (fg === null) throw new PlatformError("PERMISSION_DENIED", "no activity to ask the user from");
    const res = await launchSenderForResult(consent, "delete media asset");
    res.data?.close();
    if (res.resultCode !== RESULT_OK) throw new PlatformError("USER_CANCELLED", "the user kept the media");
    if (Build_VERSION.SDK_INT < 30) await deleteRow(cr, uri, false);
  }
}

export const remove: typeof Contract.remove = async id => {
  requireReadable();
  using uri = parseAssetId(id);
  using cr = app().getContentResolver();
  if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  await deleteRow(cr, uri, true);
};
