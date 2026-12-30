import { ContentUriSource, documentCall } from "@typelith/bindgen-android/document";
import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
// Android @lapisui/media-library/manage (isolated module media_library_manage_android):
// Handles Android 14+ limited visual media selection (READ_MEDIA_VISUAL_USER_SELECTED), MediaStore list/open/delete.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Build_VERSION, ContentUris, LapisDocument, LapisHost, LapisMedia, Uri, type Context } from "../../gen/android-manage.gen.js";
import { manageApplicationContext } from "./android-bridge.js";

const LOCATION = "android.permission.ACCESS_MEDIA_LOCATION";
const READ_MEDIA_IMAGES = "android.permission.READ_MEDIA_IMAGES";
const READ_MEDIA_VIDEO = "android.permission.READ_MEDIA_VIDEO";
const READ_MEDIA_VISUAL_USER_SELECTED = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED";
const READ_EXTERNAL_STORAGE = "android.permission.READ_EXTERNAL_STORAGE";
const IMAGES_URI = "content://media/external/images/media";
const VIDEO_URI = "content://media/external/video/media";
const PERMISSION_GRANTED = 0;

function requiredPermissions(): string[] {
  const sdk = Build_VERSION.SDK_INT();
  if (sdk >= 34) return [READ_MEDIA_IMAGES, READ_MEDIA_VIDEO, READ_MEDIA_VISUAL_USER_SELECTED];
  if (sdk >= 33) return [READ_MEDIA_IMAGES, READ_MEDIA_VIDEO];
  return [READ_EXTERNAL_STORAGE];
}

function checkPermissionSync(app: Context): Contract.MediaLibraryPermission {
  const sdk = Build_VERSION.SDK_INT();
  if (sdk >= 33) {
    const img = app.checkSelfPermission(READ_MEDIA_IMAGES) === PERMISSION_GRANTED;
    const vid = app.checkSelfPermission(READ_MEDIA_VIDEO) === PERMISSION_GRANTED;
    if (img || vid) return "granted";
    if (sdk >= 34 && app.checkSelfPermission(READ_MEDIA_VISUAL_USER_SELECTED) === PERMISSION_GRANTED) {
      return "limited";
    }
    const asked = LapisHost.permissionAsked(READ_MEDIA_IMAGES) || LapisHost.permissionAsked(READ_MEDIA_VIDEO);
    return asked ? "denied" : "prompt";
  }
  if (app.checkSelfPermission(READ_EXTERNAL_STORAGE) === PERMISSION_GRANTED) return "granted";
  return LapisHost.permissionAsked(READ_EXTERNAL_STORAGE) ? "denied" : "prompt";
}

function assetKey(id: string): { kind: "image" | "video"; rowId: bigint } {
  const m = /^(image|video):(\d{1,19})$/.exec(id);
  if (m === null || BigInt(m[2]!) > 9223372036854775807n) throw new PlatformError("UNSUPPORTED_OPTION", `invalid media asset id: ${id}`);
  return { kind: m[1] as "image" | "video", rowId: BigInt(m[2]!) };
}

function parseAssetId(id: string): { uri: Uri } {
  const { kind, rowId } = assetKey(id);
  const base = Uri.parse(kind === "image" ? IMAGES_URI : VIDEO_URI);
  if (base === undefined) throw new PlatformError("INTERNAL");
  try {
    return { uri: ContentUris.withAppendedId(base, rowId) };
  } finally {
    void base.close();
  }
}

export const getPermission: typeof Contract.getPermission = async () => checkPermissionSync(manageApplicationContext());

export const requestPermission: typeof Contract.requestPermission = async () => {
  const app = manageApplicationContext();
  const current = checkPermissionSync(app);
  if (current === "granted" && app.checkSelfPermission(LOCATION) === PERMISSION_GRANTED) return current;
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [...requiredPermissions(), LOCATION], "request media library permission");
  return checkPermissionSync(app);
};

export const manageSelection: typeof Contract.manageSelection = async () => {
  const app = manageApplicationContext();
  if (Build_VERSION.SDK_INT() < 34) return checkPermissionSync(app);
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [READ_MEDIA_IMAGES, READ_MEDIA_VIDEO, READ_MEDIA_VISUAL_USER_SELECTED], "manage media selection");
  return checkPermissionSync(app);
};

function requireReadable(app: Context): void {
  const p = checkPermissionSync(app);
  if (p !== "granted" && p !== "limited") throw new PlatformError("PERMISSION_DENIED");
}

// LapisMedia.COLUMNS. Keep long ids, timestamps used for paging and generations as decimal strings.
type Row = [string, string, number, string | null, string | null, number, number, number | null, string | null];

function info(row: Row): Contract.AssetInfo {
  const [key, , media, name, mime, size, modified, takenMs, generation] = row;
  const kind = media === 1 ? "image" : "video";
  const id = kind + ":" + key;
  return {
    id, kind, name: name ?? id, mimeType: mime ?? "application/octet-stream", size,
    modifiedMs: modified * 1000, takenMs, version: generation ?? modified + ":" + size, pairedVideo: null,
  };
}

async function rows(row: bigint, added: bigint, limit: number): Promise<Row[]> {
  const app = manageApplicationContext();
  requireReadable(app);
  const bytes = await documentCall(done => LapisMedia.query(app, row, added, limit, done));
  if (bytes === undefined) throw new PlatformError("INTERNAL", "missing MediaStore page");
  return JSON.parse(new TextDecoder().decode(bytes)) as Row[];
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

export const listAssets: typeof Contract.listAssets = async ({ after, limit = 500 } = {}) => {
  if (!Number.isInteger(limit) || limit < 1 || limit >= 2147483647) throw new RangeError("Invalid page size");
  const [id, added] = after === undefined ? [-1n, -1n] as const : boundary(after);
  const page = await rows(id, added, limit + 1);
  let next: string | null = null;
  if (page.length > limit) {
    page.pop();
    const last = page[limit - 1]!;
    next = btoa(last[1] + ":" + last[0]);
  }
  return { items: page.map(info), next };
};

export const assetInfo: typeof Contract.assetInfo = async id => {
  const { kind, rowId } = assetKey(id);
  const row = (await rows(rowId, -1n, 1))[0];
  if (row === undefined) return null;
  const item = info(row);
  return item.kind === kind ? item : null;
};

class AndroidMediaAsset extends ContentUriSource<Uri> implements Contract.MediaAsset {
  readonly id: string;
  readonly original: boolean;

  constructor(app: Context, item: Contract.AssetInfo, uri: Uri, original: boolean) {
    super(u => LapisDocument.at(app, u), uri, item.name, item.mimeType, item.size, "asset lease is closed");
    this.id = item.id;
    this.original = original;
  }
}

export const openAsset: typeof Contract.openAsset = async id => {
  const item = await assetInfo(id);
  if (item === null) throw new PlatformError("UNSUPPORTED_OPTION", `media asset not found: ${id}`);
  const app = manageApplicationContext();
  const original = app.checkSelfPermission(LOCATION) === PERMISSION_GRANTED;
  const { uri } = parseAssetId(id);
  if (!original) return new AndroidMediaAsset(app, item, uri, false);
  try {
    const full = LapisMedia.original(uri);
    if (full === undefined) throw new PlatformError("INTERNAL", "missing original URI");
    return new AndroidMediaAsset(app, item, full, true);
  } finally {
    void uri.close();
  }
};

export const deleteAsset: typeof Contract.deleteAsset = async id => {
  const app = manageApplicationContext();
  requireReadable(app);
  const { uri } = parseAssetId(id);
  try {
    await documentCall(done => LapisMedia.deleteRow(app, uri, done));
  } finally {
    void uri.close();
  }
};
