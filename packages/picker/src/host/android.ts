import { ContentUriSource, documentCall } from "@typelith/bindgen-android/document";
// Android: @lapisui/picker over the real JNI bridge (@typelith/bindgen-android): 0 permissions.
//   openFiles      ACTION_OPEN_DOCUMENT via LapisHost.launchIntentForResult -> content:// URIs wrapped as PickedFile (ContentResolver streams)
//   openDirectory  ACTION_OPEN_DOCUMENT_TREE via LapisHost.launchIntentForResult -> DocumentsContract tree traversal (opaque IDs)
//   saveFile       ACTION_CREATE_DOCUMENT via LapisHost.launchIntentForResult -> a WritableStream into a LapisDocument, which replaces the document on close
//   exportFile     saveFile + streaming pipeTo
//   pickMedia      Android 13+ Photo Picker (ACTION_PICK_IMAGES) for image/video; SAF ACTION_OPEN_DOCUMENT fallback for audio or API < 33
import type * as Contract from "../contract.ts";
import { closeOwned, PlatformError, type Bytes } from "@lapisui/capability-types";
import { Build_VERSION, DocumentsContract, Intent, LapisDocument, LapisHost, type Context, type Uri } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { readAtMost } from "./read-bytes.js";
import { mediaIntentSpec, mimeTypesOf } from "./android-map.js";

const ACTION_OPEN_DOCUMENT = "android.intent.action.OPEN_DOCUMENT";
const ACTION_OPEN_DOCUMENT_TREE = "android.intent.action.OPEN_DOCUMENT_TREE";
const ACTION_CREATE_DOCUMENT = "android.intent.action.CREATE_DOCUMENT";
const CATEGORY_OPENABLE = "android.intent.category.OPENABLE";
const EXTRA_ALLOW_MULTIPLE = "android.intent.extra.ALLOW_MULTIPLE";
const EXTRA_MIME_TYPES = "android.intent.extra.MIME_TYPES";
const EXTRA_TITLE = "android.intent.extra.TITLE";
const EXTRA_PICK_IMAGES_MAX = "android.provider.extra.PICK_IMAGES_MAX";
const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const FLAG_GRANT_WRITE_URI_PERMISSION = 0x00000002;
const RESULT_OK = -1;

const DISPLAY_NAME = "_display_name";
const SIZE = "_size";
const COL_DOC_ID = "document_id";
const COL_MIME_TYPE = "mime_type";
const COL_FLAGS = "flags";
const FLAG_SUPPORTS_WRITE = 2;
const MIME_DIR = "vnd.android.document/directory";

interface ActivityResult {
  readonly resultCode: number;
  readonly data: Intent | undefined;
  readonly error: string | undefined;
}

function launchForResult(intent: Intent): Promise<ActivityResult> {
  return new Promise<ActivityResult>((resolve, reject) => {
    const started = LapisHost.launchIntentForResult(intent, (resultCode, data, error) => {
      resolve({ resultCode, data, error });
    });
    if (!started) reject(new PlatformError("INTERNAL", "no foreground Activity to launch picker"));
  });
}

/** The URIs of an answer, `max` at most. The caller owns them. */
function collectUris(data: Intent, max: number): Uri[] {
  const uris: Uri[] = [];
  const clip = data.getClipData();
  if (clip !== undefined) {
    try {
      const n = clip.getItemCount();
      for (let i = 0; i < n; i++) {
        const item = clip.getItemAt(i);
        if (item !== undefined) {
          try {
            const u = item.getUri();
            if (u !== undefined) uris.push(u);
            if (uris.length > max) throw new PlatformError("UNSUPPORTED_OPTION", "too many items selected");
          } finally {
            void item.close();
          }
        }
      }
    } catch (error) {
      for (const uri of uris) void uri.close();
      throw error;
    } finally {
      void clip.close();
    }
  }
  if (uris.length === 0) {
    const single = data.getData();
    if (single !== undefined) uris.push(single);
  }
  return uris;
}

function queryMeta(app: Context, uri: Uri): { name: string; mimeType: string; size: number | null } {
  let name = uri.getLastPathSegment() ?? "file";
  let size: number | null = null;
  let mimeType = "application/octet-stream";
  const cr = app.getContentResolver();
  if (cr !== undefined) {
    try {
      const resolved = cr.getType(uri);
      if (resolved !== undefined && resolved !== "") mimeType = resolved;
      const cursor = cr.query(uri, [DISPLAY_NAME, SIZE], undefined, undefined, undefined);
      if (cursor !== undefined) {
        try {
          if (cursor.moveToFirst()) {
            const ni = cursor.getColumnIndex(DISPLAY_NAME);
            if (ni >= 0 && !cursor.isNull(ni)) {
              const dn = cursor.getString(ni);
              if (dn !== undefined && dn !== "") name = dn;
            }
            const si = cursor.getColumnIndex(SIZE);
            if (si >= 0 && !cursor.isNull(si)) size = Number(cursor.getLong(si));
          }
        } finally {
          closeOwned(cursor);
        }
      }
    } finally {
      void cr.close();
    }
  }
  return { name, mimeType, size };
}

/** DocumentsContract.Document: may `uri` be written? Asked before the application writes; a provider that does not say is tried. */
function supportsWrite(app: Context, uri: Uri): boolean {
  const cr = app.getContentResolver();
  if (cr === undefined) return true;
  try {
    const cursor = cr.query(uri, [COL_FLAGS], undefined, undefined, undefined);
    if (cursor === undefined) return true;
    try {
      const column = cursor.moveToFirst() ? cursor.getColumnIndex(COL_FLAGS) : -1;
      return column < 0 || cursor.isNull(column) || (Number(cursor.getLong(column)) & FLAG_SUPPORTS_WRITE) !== 0;
    } finally {
      closeOwned(cursor);
    }
  } finally {
    void cr.close();
  }
}

/** Collects what is written and replaces the document's content when the writable closes; `discard` before that leaves it as it was.
 *  `settled` is told how it ended: the new size, or null. */
function replacement(app: Context, uri: Uri, settled: (size: number | null) => void): { writable: WritableStream<Uint8Array>; discard: () => Promise<void> } {
  let document = LapisDocument.at(app, uri);
  if (document === undefined) throw new PlatformError("INTERNAL");
  let size = 0;
  const take = (): typeof document => { const d = document; document = undefined; return d; };
  const discard = async (): Promise<void> => {
    const d = take();
    if (d === undefined) return;
    try { d.discard(); } finally { void d.close(); settled(null); }
  };
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      if (document === undefined) throw new PlatformError("INTERNAL", "saved file stream is closed");
      // An errored stream calls no sink again: what was staged goes now.
      try { if (chunk.byteLength > 0) document.write(chunk); }
      catch (error) { void discard(); throw error; }
      size += chunk.byteLength;
    },
    async close() {
      const d = take();
      if (d === undefined) throw new PlatformError("INTERNAL", "saved file stream is closed");
      let written: number | null = null;
      try {
        await documentCall(done => d.commit(done));
        written = size;
      } finally {
        void d.close();
        settled(written);
      }
    },
    abort: discard,
  });
  return { writable, discard };
}

class AndroidPickedFile extends ContentUriSource<Uri> implements Contract.PickedFile {
  readonly #app: Context;
  readonly #readOnly: string | null;
  readonly #saves = new Set<() => Promise<void>>();
  /** `readOnly`: why the user did not allow writing it, or null. */
  constructor(app: Context, uri: Uri, readOnly: string | null = null) {
    const meta = queryMeta(app, uri);
    super(u => LapisDocument.at(app, u), uri, meta.name, meta.mimeType, meta.size, "picked file lease is closed");
    this.#app = app;
    this.#readOnly = readOnly;
  }

  async createWritable(): Promise<WritableStream<Uint8Array>> {
    const uri = this.uri;
    if (this.#readOnly !== null) throw new PlatformError("PERMISSION_DENIED", this.#readOnly);
    if (!supportsWrite(this.#app, uri)) throw new PlatformError("PERMISSION_DENIED", `${this.name} cannot be written`);
    const { writable, discard } = replacement(this.#app, uri, size => {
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
function selected(app: Context, data: Intent, max: number, readOnly: string | null): AndroidSelection {
  const uris = collectUris(data, max);
  try {
    return new AndroidSelection(uris.map(uri => new AndroidPickedFile(app, uri, readOnly)));
  } catch (error) {
    for (const uri of uris) void uri.close();
    throw error;
  }
}

export const openFiles: typeof Contract.openFiles = async (opts = {}) => {
  const app = applicationContext();
  const mimes = mimeTypesOf(opts.types);
  const intent = Intent.initString(ACTION_OPEN_DOCUMENT);
  try {
    intent.addCategory(CATEGORY_OPENABLE);
    intent.setType(mimes.length === 1 ? mimes[0]! : "*/*");
    if (mimes.length > 1) intent.putExtraStringStringArray(EXTRA_MIME_TYPES, mimes);
    if (opts.multiple) intent.putExtraStringBoolean(EXTRA_ALLOW_MULTIPLE, true);
    intent.addFlags(FLAG_GRANT_READ_URI_PERMISSION | FLAG_GRANT_WRITE_URI_PERMISSION);
    const res = await launchForResult(intent);
    if (res.error !== undefined) throw new PlatformError("INTERNAL", res.error);
    if (res.resultCode !== RESULT_OK || res.data === undefined) {
      if (res.data !== undefined) void res.data.close();
      return new AndroidSelection([]);
    }
    try {
      return selected(app, res.data, Infinity, null);
    } finally {
      void res.data.close();
    }
  } finally {
    void intent.close();
  }
};

/** What the user chose, held by it and the directories opened under it: any of them may be closed first. */
interface Tree { readonly uri: Uri; users: number }

class AndroidPickedDirectory implements Contract.PickedDirectory {
  readonly #app: Context;
  readonly #tree: Tree;
  readonly #docId: string;
  readonly #writable: boolean;
  readonly #children = new Map<string, { docId: string; kind: "file" | "directory" }>();
  #closed = false;

  constructor(app: Context, tree: Tree, docId: string, writable: boolean) {
    this.#app = app;
    this.#tree = tree;
    tree.users++;
    this.#docId = docId;
    this.#writable = writable;
  }

  async *entries(): AsyncIterable<Contract.DirectoryEntry> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const cr = this.#app.getContentResolver();
    if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(this.#tree.uri, this.#docId);
    if (childrenUri === undefined) { void cr.close(); return; }
    const rows: Contract.DirectoryEntry[] = [];
    try {
      const cursor = cr.query(childrenUri, [COL_DOC_ID, DISPLAY_NAME, COL_MIME_TYPE], undefined, undefined, undefined);
      if (cursor === undefined) throw new PlatformError("INTERNAL", "the document provider did not answer");
      {
        try {
          const idCol = cursor.getColumnIndex(COL_DOC_ID);
          const nameCol = cursor.getColumnIndex(DISPLAY_NAME);
          const mimeCol = cursor.getColumnIndex(COL_MIME_TYPE);
          if (cursor.moveToFirst()) {
            do {
              if (idCol < 0 || cursor.isNull(idCol)) continue;
              const docId = cursor.getString(idCol);
              if (docId === undefined) continue;
              const name = (nameCol >= 0 && !cursor.isNull(nameCol) ? cursor.getString(nameCol) : undefined) ?? docId;
              const mime = mimeCol >= 0 && !cursor.isNull(mimeCol) ? cursor.getString(mimeCol) : undefined;
              const kind: "file" | "directory" = mime === MIME_DIR ? "directory" : "file";
              this.#children.set(docId, { docId, kind });
              rows.push({ id: docId, name, kind });
            } while (cursor.moveToNext());
          }
        } finally {
          closeOwned(cursor);
        }
      }
    } finally {
      void childrenUri.close();
      void cr.close();
    }
    for (const r of rows) yield r;
  }

  async openFile(id: string): Promise<Contract.PickedFile> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const entry = this.#children.get(id);
    if (entry === undefined || entry.kind !== "file") throw new PlatformError("UNSUPPORTED_OPTION", "not a file entry");
    const uri = DocumentsContract.buildDocumentUriUsingTree(this.#tree.uri, entry.docId);
    if (uri === undefined) throw new PlatformError("INTERNAL");
    return new AndroidPickedFile(this.#app, uri, this.#writable ? null : "the directory was opened for reading: openDirectory({ mode: \"readwrite\" })");
  }

  async openDirectory(id: string): Promise<Contract.PickedDirectory> {
    if (this.#closed) throw new PlatformError("INTERNAL", "directory lease is closed");
    const entry = this.#children.get(id);
    if (entry === undefined || entry.kind !== "directory") throw new PlatformError("UNSUPPORTED_OPTION", "not a directory entry");
    return new AndroidPickedDirectory(this.#app, this.#tree, entry.docId, this.#writable);
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#children.clear();
    if (--this.#tree.users === 0) void this.#tree.uri.close();
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const openDirectory: typeof Contract.openDirectory = async opts => {
  const app = applicationContext();
  const intent = Intent.initString(ACTION_OPEN_DOCUMENT_TREE);
  try {
    intent.addFlags(opts?.mode === "readwrite" ? (FLAG_GRANT_READ_URI_PERMISSION | FLAG_GRANT_WRITE_URI_PERMISSION) : FLAG_GRANT_READ_URI_PERMISSION);
    const res = await launchForResult(intent);
    if (res.error !== undefined) throw new PlatformError("INTERNAL", res.error);
    if (res.resultCode !== RESULT_OK || res.data === undefined) {
      if (res.data !== undefined) void res.data.close();
      return null;
    }
    const treeUri = res.data.getData();
    void res.data.close();
    if (treeUri === undefined) return null;
    const docId = DocumentsContract.getTreeDocumentId(treeUri);
    if (docId === undefined) { void treeUri.close(); throw new PlatformError("INTERNAL", "missing tree document id"); }
    return new AndroidPickedDirectory(app, { uri: treeUri, users: 0 }, docId, opts?.mode === "readwrite");
  } finally {
    void intent.close();
  }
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
  const app = applicationContext();
  const mimes = mimeTypesOf(opts.types);
  const intent = Intent.initString(ACTION_CREATE_DOCUMENT);
  try {
    intent.addCategory(CATEGORY_OPENABLE);
    intent.setType(mimes[0] ?? "application/octet-stream");
    if (opts.suggestedName !== undefined) intent.putExtraStringString(EXTRA_TITLE, opts.suggestedName);
    intent.addFlags(FLAG_GRANT_WRITE_URI_PERMISSION);
    const res = await launchForResult(intent);
    if (res.error !== undefined) throw new PlatformError("INTERNAL", res.error);
    if (res.resultCode !== RESULT_OK || res.data === undefined) {
      if (res.data !== undefined) void res.data.close();
      return null;
    }
    const uri = res.data.getData();
    void res.data.close();
    if (uri === undefined) return null;
    const meta = queryMeta(app, uri);
    const { writable, discard } = replacement(app, uri, () => { void uri.close(); });
    // Closing the lease without closing `writable` abandons the save: an existing document keeps its content.
    return new AndroidSavedFile(meta.name, writable, discard);
  } finally {
    void intent.close();
  }
};

export const exportFile: typeof Contract.exportFile = async (source, opts = {}) => {
  const suggestedName = opts.suggestedName ?? (source as { readonly name?: string }).name ?? "export";
  const saved = await saveFile({ ...opts, suggestedName });
  if (saved === null) return "cancelled";
  try {
    const stream = source instanceof Blob ? source.stream() : await source.openStream();
    await stream.pipeTo(saved.writable);
    return "written";
  } finally {
    await saved.close();
  }
};

export const pickMedia: typeof Contract.pickMedia = async (opts = {}) => {
  const app = applicationContext();
  const spec = mediaIntentSpec(opts, Build_VERSION.SDK_INT());
  const intent = Intent.initString(spec.action);
  try {
    if (!spec.photoPicker) intent.addCategory(CATEGORY_OPENABLE);
    intent.setType(spec.mimeType);
    if (spec.photoPicker && spec.maxItems > 1) {
      intent.putExtraStringInt(EXTRA_PICK_IMAGES_MAX, spec.maxItems);
    } else if (!spec.photoPicker) {
      if (spec.extraMimeTypes.length > 1) intent.putExtraStringStringArray(EXTRA_MIME_TYPES, spec.extraMimeTypes);
      if (spec.maxItems > 1) intent.putExtraStringBoolean(EXTRA_ALLOW_MULTIPLE, true);
    }
    intent.addFlags(FLAG_GRANT_READ_URI_PERMISSION);
    const res = await launchForResult(intent);
    if (res.error !== undefined) throw new PlatformError("INTERNAL", res.error);
    if (res.resultCode !== RESULT_OK || res.data === undefined) {
      if (res.data !== undefined) void res.data.close();
      return new AndroidSelection([]);
    }
    try {
      return selected(app, res.data, spec.maxItems, "picked media can only be read: use openFiles to save to the file");
    } finally {
      void res.data.close();
    }
  } finally {
    void intent.close();
  }
};
