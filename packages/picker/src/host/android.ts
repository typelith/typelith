// Android: @lapisui/picker over `jni` of `lith:ffi`: 0 permissions.
//   openFiles      ACTION_OPEN_DOCUMENT via launchActivityForResult -> content:// URIs wrapped as PickedFile (ContentResolver streams)
//   openDirectory  ACTION_OPEN_DOCUMENT_TREE via launchActivityForResult -> DocumentsContract tree traversal (opaque IDs)
//   saveFile       ACTION_CREATE_DOCUMENT via launchActivityForResult -> a WritableStream into a LapisDocument, which replaces the document on close
//   exportFile     saveFile + streaming pipeTo
//   pickMedia      Android 13+ Photo Picker (ACTION_PICK_IMAGES) for image/video; SAF ACTION_OPEN_DOCUMENT fallback for audio or API < 33
import { jni } from "lith:ffi";
import type * as Contract from "../contract.ts";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { application, launchActivityForResult } from "@typelith/bindgen-android/context";
import { ContentUriSource, ffiDocument, ffiDocumentCall, type DocumentReader } from "@typelith/bindgen-android/document";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Build_VERSION,
  Context,
  DocumentsContract,
  Intent,
  LapisDocument,
  LapisDocument_Callback,
  type Uri,
} from "../gen/android.gen.js";
import { readAtMost } from "./read-bytes.js";
import { mediaIntentSpec, mimeTypesOf } from "./android-map.js";

const EXTRA_PICK_IMAGES_MAX = "android.provider.extra.PICK_IMAGES_MAX";
const RESULT_OK = -1;

const DISPLAY_NAME = "_display_name";
const SIZE = "_size";
const COL_DOC_ID = "document_id";
const COL_MIME_TYPE = "mime_type";
const COL_FLAGS = "flags";
const FLAG_SUPPORTS_WRITE = 2;
const MIME_DIR = "vnd.android.document/directory";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

const makeDocumentCallback = (onResult: (chunk: Uint8Array | null, code: string | null, message: string | null) => void) =>
  LapisDocument_Callback.implement({ onResult }, 0);

function openDocument(uri: Uri): DocumentReader | undefined {
  const doc = LapisDocument.at(app(), uri);
  return doc === null ? undefined : ffiDocument(doc, makeDocumentCallback);
}

/** The URIs of an answer, `max` at most. The caller owns them. */
function collectUris(data: Intent, max: number): Uri[] {
  const uris: Uri[] = [];
  using clip = data.getClipData();
  if (clip !== null) {
    try {
      const n = clip.getItemCount();
      for (let i = 0; i < n; i++) {
        using item = clip.getItemAt(i);
        if (item !== null) {
          const u = item.getUri();
          if (u !== null) uris.push(u);
          if (uris.length > max) throw new PlatformError("UNSUPPORTED_OPTION", "too many items selected");
        }
      }
    } catch (error) {
      for (const uri of uris) uri.close();
      throw error;
    }
  }
  if (uris.length === 0) {
    const single = data.getData();
    if (single !== null) uris.push(single);
  }
  return uris;
}

function queryMeta(uri: Uri): { name: string; mimeType: string; size: number | null } {
  let name = uri.getLastPathSegment() ?? "file";
  let size: number | null = null;
  let mimeType = "application/octet-stream";
  using cr = app().getContentResolver();
  if (cr !== null) {
    const resolved = cr.getType(uri);
    if (resolved !== null && resolved !== "") mimeType = resolved;
    using cursor = cr.query(uri, [DISPLAY_NAME, SIZE], null, null, null);
    if (cursor !== null) {
      try {
        if (cursor.moveToFirst()) {
          const ni = cursor.getColumnIndex(DISPLAY_NAME);
          if (ni >= 0 && !cursor.isNull(ni)) {
            const dn = cursor.getString(ni);
            if (dn !== null && dn !== "") name = dn;
          }
          const si = cursor.getColumnIndex(SIZE);
          if (si >= 0 && !cursor.isNull(si)) size = Number(cursor.getLong(si));
        }
      } finally {
        cursor.close_();
      }
    }
  }
  return { name, mimeType, size };
}

/** DocumentsContract.Document: may `uri` be written? Asked before the application writes; a provider that does not say is tried. */
function supportsWrite(uri: Uri): boolean {
  using cr = app().getContentResolver();
  if (cr === null) return true;
  using cursor = cr.query(uri, [COL_FLAGS], null, null, null);
  if (cursor === null) return true;
  try {
    const column = cursor.moveToFirst() ? cursor.getColumnIndex(COL_FLAGS) : -1;
    return column < 0 || cursor.isNull(column) || (Number(cursor.getLong(column)) & FLAG_SUPPORTS_WRITE) !== 0;
  } finally {
    cursor.close_();
  }
}

/** Collects what is written and replaces the document's content when the writable closes; `discard` before that leaves it as it was.
 *  `settled` is told how it ended: the new size, or null. */
function replacement(uri: Uri, settled: (size: number | null) => void): { writable: WritableStream<Uint8Array>; discard: () => Promise<void> } {
  let document: LapisDocument | null = LapisDocument.at(app(), uri);
  if (document === null) throw new PlatformError("INTERNAL");
  let size = 0;
  const take = (): LapisDocument | null => { const d = document; document = null; return d; };
  const discard = async (): Promise<void> => {
    const d = take();
    if (d === null) return;
    try { d.discard(); } finally { d.close(); settled(null); }
  };
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (document === null) throw new PlatformError("INTERNAL", "saved file stream is closed");
      // An errored stream calls no sink again: what was staged goes now.
      try { if (chunk.byteLength > 0) await document.write(chunk); }
      catch (error) { await discard(); throw error instanceof jni.JavaException ? javaError(error) : error; }
      size += chunk.byteLength;
    },
    async close() {
      const d = take();
      if (d === null) throw new PlatformError("INTERNAL", "saved file stream is closed");
      let written: number | null = null;
      try {
        await ffiDocumentCall(makeDocumentCallback, done => d.commit(done));
        written = size;
      } finally {
        d.close();
        settled(written);
      }
    },
    abort: discard,
  });
  return { writable, discard };
}

class AndroidPickedFile extends ContentUriSource<Uri> implements Contract.PickedFile {
  readonly #readOnly: string | null;
  readonly #saves = new Set<() => Promise<void>>();
  /** `readOnly`: why the user did not allow writing it, or null. */
  constructor(uri: Uri, readOnly: string | null = null) {
    const meta = queryMeta(uri);
    super(openDocument, uri, meta.name, meta.mimeType, meta.size, "picked file lease is closed");
    this.#readOnly = readOnly;
  }

  async createWritable(): Promise<WritableStream<Uint8Array>> {
    const uri = this.uri;
    if (this.#readOnly !== null) throw new PlatformError("PERMISSION_DENIED", this.#readOnly);
    if (!supportsWrite(uri)) throw new PlatformError("PERMISSION_DENIED", `${this.name} cannot be written`);
    const { writable, discard } = replacement(uri, size => {
      this.#saves.delete(discard);
      if (size !== null) this.size = size;
    });
    this.#saves.add(discard);
    return writable;
  }

  override async close(): Promise<void> {
    await Promise.all([...this.#saves].map(discard => discard()));
    await super.close();
  }

  async readBytes(maxBytes: number, opts?: { signal?: AbortSignal }): Promise<Bytes> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid byte limit");
    if (this.size !== null && this.size > maxBytes) throw new PlatformError("TOO_LARGE");
    return readAtMost(await this.openStream(opts), maxBytes);
  }
}

class AndroidSelection implements Contract.FileSelection {
  readonly files: readonly Contract.PickedFile[];
  constructor(files: readonly Contract.PickedFile[]) { this.files = files; }
  async close(): Promise<void> { await Promise.all(this.files.map(f => f.close())); }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

/** The files of an answer, `max` at most; `readOnly` as in AndroidPickedFile. */
function selected(data: Intent, max: number, readOnly: string | null): AndroidSelection | null {
  const uris = collectUris(data, max);
  if (uris.length === 0) return null;
  try {
    return new AndroidSelection(uris.map(uri => new AndroidPickedFile(uri, readOnly)));
  } catch (error) {
    for (const uri of uris) uri.close();
    throw error;
  }
}

async function openDocuments(types: Contract.FileType[] | undefined, multiple: boolean): Promise<Intent | null> {
  const mimes = mimeTypesOf(types);
  using intent = Intent.create(Intent.ACTION_OPEN_DOCUMENT);
  using _c = intent.addCategory(Intent.CATEGORY_OPENABLE);
  using _t = intent.setType(mimes.length === 1 ? mimes[0]! : "*/*");
  if (mimes.length > 1) { using _m = intent.putExtraStringStringArray(Intent.EXTRA_MIME_TYPES, mimes); }
  if (multiple) { using _a = intent.putExtraStringBoolean(Intent.EXTRA_ALLOW_MULTIPLE, true); }
  using _f = intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
  const res = await launchActivityForResult(intent, "launch picker");
  if (res.resultCode !== RESULT_OK || res.data === null) {
    res.data?.close();
    return null;
  }
  return new Intent(res.data);
}

export const openFile: typeof Contract.openFile = async (opts = {}) => {
  try {
    using data = await openDocuments(opts.types, false);
    if (data === null) return null;
    const uris = collectUris(data, 1);
    if (uris.length === 0) return null;
    try {
      return new AndroidPickedFile(uris[0]!, null);
    } catch (error) {
      uris[0]!.close();
      throw error;
    }
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const openFiles: typeof Contract.openFiles = async (opts = {}) => {
  try {
    using data = await openDocuments(opts.types, true);
    return data === null ? null : selected(data, Infinity, null);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

/** What the user chose, held by it and the directories opened under it: any of them may be closed first. */
interface Tree { readonly uri: Uri; users: number }

class AndroidPickedDirectory implements Contract.PickedDirectory {
  readonly #tree: Tree;
  readonly #docId: string;
  readonly #writable: boolean;
  readonly #children = new Map<string, { docId: string; kind: "file" | "directory" }>();
  #closed = false;

  constructor(tree: Tree, docId: string, writable: boolean) {
    this.#tree = tree;
    tree.users++;
    this.#docId = docId;
    this.#writable = writable;
  }

  async *entries(): AsyncIterable<Contract.DirectoryEntry> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const rows: Contract.DirectoryEntry[] = [];
    try {
      using cr = app().getContentResolver();
      if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
      using childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(this.#tree.uri, this.#docId);
      if (childrenUri === null) return;
      using cursor = cr.query(childrenUri, [COL_DOC_ID, DISPLAY_NAME, COL_MIME_TYPE], null, null, null);
      if (cursor === null) throw new PlatformError("INTERNAL", "the document provider did not answer");
      try {
        const idCol = cursor.getColumnIndex(COL_DOC_ID);
        const nameCol = cursor.getColumnIndex(DISPLAY_NAME);
        const mimeCol = cursor.getColumnIndex(COL_MIME_TYPE);
        if (cursor.moveToFirst()) {
          do {
            if (idCol < 0 || cursor.isNull(idCol)) continue;
            const docId = cursor.getString(idCol);
            if (docId === null) continue;
            const name = (nameCol >= 0 && !cursor.isNull(nameCol) ? cursor.getString(nameCol) : null) ?? docId;
            const mime = mimeCol >= 0 && !cursor.isNull(mimeCol) ? cursor.getString(mimeCol) : null;
            const kind: "file" | "directory" = mime === MIME_DIR ? "directory" : "file";
            this.#children.set(docId, { docId, kind });
            rows.push({ id: docId, name, kind });
          } while (cursor.moveToNext());
        }
      } finally {
        cursor.close_();
      }
    } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
    for (const r of rows) yield r;
  }

  async openFile(id: string): Promise<Contract.PickedFile> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const entry = this.#children.get(id);
    if (entry === undefined || entry.kind !== "file") throw new PlatformError("UNSUPPORTED_OPTION", "not a file entry");
    try {
      const uri = DocumentsContract.buildDocumentUriUsingTree(this.#tree.uri, entry.docId);
      if (uri === null) throw new PlatformError("INTERNAL");
      return new AndroidPickedFile(uri, this.#writable ? null : "the directory was opened for reading: openDirectory({ mode: \"readwrite\" })");
    } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
  }

  async openDirectory(id: string): Promise<Contract.PickedDirectory> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const entry = this.#children.get(id);
    if (entry === undefined || entry.kind !== "directory") throw new PlatformError("UNSUPPORTED_OPTION", "not a directory entry");
    return new AndroidPickedDirectory(this.#tree, entry.docId, this.#writable);
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#children.clear();
    if (--this.#tree.users === 0) this.#tree.uri.close();
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const openDirectory: typeof Contract.openDirectory = async opts => {
  try {
    using intent = Intent.create(Intent.ACTION_OPEN_DOCUMENT_TREE);
    using _f = intent.addFlags(opts?.mode === "readwrite"
      ? (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      : Intent.FLAG_GRANT_READ_URI_PERMISSION);
    const res = await launchActivityForResult(intent, "launch picker");
    if (res.resultCode !== RESULT_OK || res.data === null) {
      res.data?.close();
      return null;
    }
    let treeUri: Uri | null;
    {
      using data = new Intent(res.data);
      treeUri = data.getData();
    }
    if (treeUri === null) return null;
    const docId = DocumentsContract.getTreeDocumentId(treeUri);
    if (docId === null) { treeUri.close(); throw new PlatformError("INTERNAL", "missing tree document id"); }
    return new AndroidPickedDirectory({ uri: treeUri, users: 0 }, docId, opts?.mode === "readwrite");
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

class AndroidSavedFile implements Contract.SavedFile {
  readonly name: string;
  readonly writable: WritableStream<Uint8Array>;
  readonly #closeFn: () => Promise<void>;
  constructor(name: string, writable: WritableStream<Uint8Array>, closeFn: () => Promise<void>) {
    this.name = name;
    this.writable = writable;
    this.#closeFn = closeFn;
  }
  close(): Promise<void> { return this.#closeFn(); }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const saveFile: typeof Contract.saveFile = async (opts = {}) => {
  const mimes = mimeTypesOf(opts.types);
  try {
    using intent = Intent.create(Intent.ACTION_CREATE_DOCUMENT);
    using _c = intent.addCategory(Intent.CATEGORY_OPENABLE);
    using _t = intent.setType(mimes[0] ?? "application/octet-stream");
    if (opts.suggestedName !== undefined) { using _n = intent.putExtra(Intent.EXTRA_TITLE, opts.suggestedName); }
    using _f = intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
    const res = await launchActivityForResult(intent, "launch picker");
    if (res.resultCode !== RESULT_OK || res.data === null) {
      res.data?.close();
      return null;
    }
    let uri: Uri | null;
    {
      using data = new Intent(res.data);
      uri = data.getData();
    }
    if (uri === null) return null;
    const meta = queryMeta(uri);
    const { writable, discard } = replacement(uri, () => { uri.close(); });
    // Closing the lease without closing `writable` abandons the save: an existing document keeps its content.
    return new AndroidSavedFile(meta.name, writable, discard);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const exportFile: typeof Contract.exportFile = async (source, opts = {}) => {
  const suggestedName = opts.suggestedName ?? (source as { readonly name?: string }).name ?? "export";
  const saved = await saveFile({ ...opts, suggestedName });
  if (saved === null) return null;
  try {
    const stream = source instanceof Blob ? source.stream() : await source.openStream();
    await stream.pipeTo(saved.writable);
    return "written";
  } finally {
    await saved.close();
  }
};

export const pickMedia: typeof Contract.pickMedia = async (opts = {}) => {
  const spec = mediaIntentSpec(opts, Build_VERSION.SDK_INT);
  try {
    using intent = Intent.create(spec.action);
    if (!spec.photoPicker) { using _c = intent.addCategory(Intent.CATEGORY_OPENABLE); }
    using _t = intent.setType(spec.mimeType);
    if (spec.photoPicker && spec.maxItems > 1) {
      using _m = intent.putExtraStringInt(EXTRA_PICK_IMAGES_MAX, spec.maxItems);
    } else if (!spec.photoPicker) {
      if (spec.extraMimeTypes.length > 1) { using _e = intent.putExtraStringStringArray(Intent.EXTRA_MIME_TYPES, spec.extraMimeTypes); }
      if (spec.maxItems > 1) { using _a = intent.putExtraStringBoolean(Intent.EXTRA_ALLOW_MULTIPLE, true); }
    }
    using _f = intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    const res = await launchActivityForResult(intent, "launch picker");
    if (res.resultCode !== RESULT_OK || res.data === null) {
      res.data?.close();
      return null;
    }
    using data = new Intent(res.data);
    return selected(data, spec.maxItems, "picked media can only be read: use openFile or openFiles to save to the file");
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};
