import type * as Contract from "../contract.ts";
import { PlatformError, webError, type Bytes } from "@lapisui/capability-types";

type Directory = FileSystemDirectoryHandle;
type Browser = typeof globalThis & {
  showOpenFilePicker?(opts: Contract.OpenOptions & { multiple?: boolean }): Promise<FileSystemFileHandle[]>;
  showDirectoryPicker?(opts?: { mode?: "read" | "readwrite" }): Promise<Directory>;
  showSaveFilePicker?(opts: Contract.SaveOptions): Promise<FileSystemFileHandle>;
};
const browser: Browser = globalThis;

async function choose<T>(show: () => Promise<T>): Promise<T | null> {
  try {
    return await show();
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    if (error instanceof Error) {
      if (error.name === "AbortError") return null;
      if (error.name === "NotAllowedError" || error.name === "SecurityError") {
        throw new PlatformError("PERMISSION_DENIED", error);
      }
    }
    throw new PlatformError("INTERNAL", error);
  }
}

/** Replaces the content of `handle` when the writable closes, then calls `saved`, which does not reject: the save has happened. Closing first gives the save up. */
async function replacement(handle: FileSystemFileHandle, saved: () => Promise<void> = async () => {}) {
  let target: FileSystemWritableFileStream;
  try { target = await handle.createWritable(); } catch (error) { throw webError(error); }
  let commit: Promise<void> | undefined;
  let rollback: Promise<void> | undefined;
  const close = (): Promise<void> => commit === undefined ? rollback ??= target.abort() : commit.catch(() => undefined);
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      try { await target.write(new Uint8Array(chunk)); } catch (error) { throw webError(error); }
    },
    close() {
      if (rollback !== undefined) throw new PlatformError("INTERNAL", `${handle.name} was not saved: its lease is closed`);
      return commit ??= target.close().catch((error: unknown) => { throw webError(error); }).then(saved);
    },
    abort: close,
  });
  return { writable, close };
}

async function read(handle: FileSystemFileHandle): Promise<File> {
  try { return await handle.getFile(); } catch (error) { throw webError(error); }
}

/** `handle`: the user allowed writing the file, not only reading it; `why` it cannot be written otherwise. */
function picked(first: File, handle: FileSystemFileHandle | null, why: PlatformError["code"] = "UNSUPPORTED_OS"): Contract.PickedFile {
  const life = new AbortController();
  let file: File | null = first; // a save makes it unreadable; null: no other one yet
  async function current(): Promise<File> {
    if (file !== null) return file;
    return file = await read(handle!);
  }
  const saves = new Set<() => Promise<void>>();
  async function close() {
    life.abort();
    await Promise.all([...saves].map(giveUp => giveUp()));
  }
  async function stream(maxBytes: number, opts?: { signal?: AbortSignal }) {
    const signal = opts?.signal ? AbortSignal.any([life.signal, opts.signal]) : life.signal;
    signal.throwIfAborted();
    const snapshot = await current();
    if (snapshot.size > maxBytes) throw new PlatformError("TOO_LARGE");
    return snapshot.stream().pipeThrough(new TransformStream<Bytes, Bytes>(), { signal });
  }
  return {
    name: first.name, mimeType: first.type, get size() { return file === null ? null : file.size; }, replay: "reopen",
    close, [Symbol.asyncDispose]: close, openStream: opts => stream(Infinity, opts),
    async asFile() { life.signal.throwIfAborted(); return current(); },
    async createWritable() {
      life.signal.throwIfAborted();
      if (handle === null) throw new PlatformError(why);
      const save = await replacement(handle, async () => {
        saves.delete(save.close);
        file = null;
        await current().catch(() => undefined); // the next read asks again
      });
      saves.add(save.close);
      if (life.signal.aborted) await save.close();
      return save.writable;
    },
    async readBytes(maxBytes, opts) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid byte limit");
      return new Uint8Array(await new Response(await stream(maxBytes, opts)).arrayBuffer());
    },
  };
}

function selection(files: Contract.PickedFile[]): Contract.FileSelection {
  async function close() { await Promise.all(files.map(file => file.close())); }
  return { files, close, [Symbol.asyncDispose]: close };
}

/** An `<input>` gives files without a way back to them. */
async function inputFiles(opts: Contract.OpenOptions & { multiple?: boolean }): Promise<Contract.PickedFile[] | null> {
  if (!globalThis.document) throw new PlatformError("UNSUPPORTED_OS");
  const input = document.createElement("input");
  input.type = "file";
  // a click without it opens nothing, and neither change nor cancel follows
  if (navigator.userActivation?.isActive === false) throw new PlatformError("PERMISSION_DENIED", "a file input opens only on a user's gesture");
  input.multiple = opts.multiple ?? false;
  input.accept = (opts.types ?? []).flatMap(type =>
    Object.entries(type.accept).flatMap(([mime, extensions]) => [mime, ...extensions])).join(",");
  const files = await new Promise<File[] | null>(resolve => {
    input.onchange = () => {
      const list = Array.from(input.files ?? []);
      resolve(list.length > 0 ? list : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
  return files === null ? null : files.map(file => picked(file, null));
}

export async function openFile(opts: Contract.OpenOptions = {}): Promise<Contract.PickedFile | null> {
  if (!browser.showOpenFilePicker) {
    const files = await inputFiles({ ...opts, multiple: false });
    return files?.[0] ?? null;
  }
  const handles = await choose(() => browser.showOpenFilePicker!({ ...opts, multiple: false }));
  const handle = handles?.[0];
  return handle ? picked(await read(handle), handle) : null;
}
openFile satisfies typeof Contract.openFile;

export async function openFiles(opts: Contract.OpenOptions = {}): Promise<Contract.FileSelection | null> {
  if (!browser.showOpenFilePicker) {
    const files = await inputFiles({ ...opts, multiple: true });
    return files === null ? null : selection(files);
  }
  const handles = await choose(() => browser.showOpenFilePicker!({ ...opts, multiple: true }));
  if (!handles?.length) return null;
  return selection(await Promise.all(handles.map(async handle => picked(await read(handle), handle))));
}
openFiles satisfies typeof Contract.openFiles;

function directory(handle: Directory, writable: boolean): Contract.PickedDirectory {
  const entries = new Map<string, FileSystemFileHandle | Directory>();
  const life = new AbortController();
  async function close() {
    life.abort();
    entries.clear();
  }
  function lookup(id: string) {
    life.signal.throwIfAborted();
    return entries.get(id);
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *entries() {
      life.signal.throwIfAborted();
      for await (const child of handle.values()) {
        life.signal.throwIfAborted();
        const id = crypto.randomUUID();
        entries.set(id, child);
        yield { id, kind: child.kind, name: child.name };
      }
    },
    async openFile(id) {
      const child = lookup(id);
      if (child?.kind !== "file") throw new PlatformError("UNSUPPORTED_OPTION");
      return picked(await read(child), writable ? child : null, "PERMISSION_DENIED");
    },
    async openDirectory(id) {
      const child = lookup(id);
      if (child?.kind !== "directory") throw new PlatformError("UNSUPPORTED_OPTION");
      return directory(child, writable);
    },
  };
}

export async function openDirectory(opts?: { mode?: "read" | "readwrite" }) {
  if (!browser.showDirectoryPicker) throw new PlatformError("UNSUPPORTED_OS");
  const handle = await choose(() => browser.showDirectoryPicker!(opts));
  return handle && directory(handle, opts?.mode === "readwrite");
}
openDirectory satisfies typeof Contract.openDirectory;

export async function saveFile(opts: Contract.SaveOptions = {}): Promise<Contract.SavedFile | null> {
  if (!browser.showSaveFilePicker) throw new PlatformError("UNSUPPORTED_OS");
  const handle = await choose(() => browser.showSaveFilePicker!(opts));
  if (!handle) return null;
  const { writable, close } = await replacement(handle);
  return { name: handle.name, writable, close, [Symbol.asyncDispose]: close };
}
saveFile satisfies typeof Contract.saveFile;

export async function exportFile(source: Contract.Source | Blob, opts: Contract.SaveOptions = {}): Promise<"written" | "submitted" | null> {
  const suggestedName = opts.suggestedName ?? ("name" in source ? source.name : "download");
  if (browser.showSaveFilePicker) {
    const saved = await saveFile({ ...opts, suggestedName });
    if (!saved) return null;
    try {
      const stream = source instanceof Blob ? source.stream() : await source.openStream();
      await stream.pipeTo(saved.writable);
      return "written";
    } finally {
      await saved.close();
    }
  }
  if (!globalThis.document) throw new PlatformError("UNSUPPORTED_OS");
  // A download URL needs a Blob. Never buffer a potentially unbounded Source.
  const blob = source instanceof Blob ? source : "asFile" in source
    ? await (source as Contract.PickedFile).asFile() : null;
  if (!blob) throw new PlatformError("UNSUPPORTED_OPTION");
  const link = document.createElement("a");
  link.download = suggestedName;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
    return "submitted";
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  }
}
exportFile satisfies typeof Contract.exportFile;

export async function pickMedia(opts: Contract.MediaOptions = {}): Promise<Contract.FileSelection | null> {
  const max = opts.maxItems ?? 1;
  const types = opts.mediaTypes ?? ["image", "video"];
  if (!Number.isSafeInteger(max) || max < 1 || !types.length) throw new PlatformError("UNSUPPORTED_OPTION");
  const accept = Object.fromEntries(types.map(kind => [kind + "/*", []]));
  const files = await inputFiles({ multiple: max > 1, types: [{ accept }] });
  if (files === null) return null;
  const result = selection(files);
  if (result.files.length > max || result.files.some(file => !types.some(t => file.mimeType.startsWith(t + "/")))) {
    await result.close();
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  return result;
}
pickMedia satisfies typeof Contract.pickMedia;
