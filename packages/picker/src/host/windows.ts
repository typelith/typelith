// Windows (@lapisui/picker): classic COM IFileOpenDialog / IFileSaveDialog, projected from
// Windows.Win32.winmd into ../gen/windows.gen.ts via `lith bindgen winmd --ffi` with `thread: "main"`.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { wincom } from "lith:ffi";
import { readdirSync, realpathSync, statSync } from "lith:fs";
import { desktopFile, selection } from "./desktop-file.js";
import { nativeWindow, windowClosing } from "@lapisui/core/window-runtime";
import { GetWindow, PostMessageW } from "../gen/win32/windows.gen.js";
import { exportTo, savedFile } from "./saved-file.js";
import {
  FILEOPENDIALOGOPTIONS, FileOpenDialog, FileSaveDialog, SIGDN,
} from "../gen/windows.gen.js";

const ERROR_CANCELLED = 0x800704c7;
const GW_ENABLEDPOPUP = 6, WM_CLOSE = 0x0010;

interface FilterSpec {
  readonly pszName: string;
  readonly pszSpec: string;
}

function ownedDialog() {
  const owner = nativeWindow();
  const signal = windowClosing();
  const cancel = () => {
    if (owner === 0n) return;
    const popup = GetWindow(owner, GW_ENABLEDPOPUP);
    if (popup !== 0n && popup !== owner) PostMessageW(popup, WM_CLOSE, 0n, 0n);
  };
  return async (dialog: { show(owner: bigint): Promise<void> }): Promise<void> => {
    if (signal?.aborted) throw new PlatformError("USER_CANCELLED");
    signal?.addEventListener("abort", cancel, { once: true });
    try { await dialog.show(owner); }
    finally { signal?.removeEventListener("abort", cancel); }
  };
}

function baseName(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i >= 0 ? path.slice(i + 1) : path;
}

const MIME = new Map<string, string>([
  ["txt", "text/plain"], ["md", "text/markdown"], ["json", "application/json"], ["pdf", "application/pdf"],
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["gif", "image/gif"], ["webp", "image/webp"], ["bmp", "image/bmp"],
  ["mp4", "video/mp4"], ["mkv", "video/x-matroska"], ["mov", "video/quicktime"], ["webm", "video/webm"], ["avi", "video/x-msvideo"],
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["flac", "audio/flac"], ["ogg", "audio/ogg"], ["m4a", "audio/mp4"],
]);

function guessMime(name: string): string {
  const dot = name.lastIndexOf(".");
  return (dot < 0 ? undefined : MIME.get(name.slice(dot + 1).toLowerCase())) ?? "application/octet-stream";
}

function toFilterSpecs(types?: Contract.FileType[]): FilterSpec[] {
  if (!types || types.length === 0) return [];
  const specs: FilterSpec[] = [];
  for (const t of types) {
    const exts: string[] = [];
    for (const [mime, list] of Object.entries(t.accept) as [string, string[]][]) {
      // the dialog filters by name only: a MIME type given alone stands for the extensions known here
      const known = list.length > 0 ? list : [...MIME].filter(([, type]) => type === mime || (mime.endsWith("/*") && type.startsWith(mime.slice(0, -1)))).map(([ext]) => ext);
      // none known: any filter would hide the files asked for
      if (known.length === 0) return [];
      for (const ext of known) {
        const clean = ext.startsWith(".") ? "*" + ext : ext.includes("*") ? ext : "*." + ext;
        if (!exts.includes(clean)) exts.push(clean);
      }
    }
    if (exts.length > 0) {
      specs.push({ pszName: t.description ?? exts.join(", "), pszSpec: exts.join(";") });
    }
  }
  return specs;
}

function isCancelled(err: unknown): boolean {
  return (err instanceof PlatformError && err.code === "USER_CANCELLED")
    || (err instanceof wincom.WincomError && err.hresult === ERROR_CANCELLED);
}

function wrapError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError("INTERNAL", err);
}

/** `writable`: the user allowed writing it, not only reading. */
function pickedFile(filePath: string, writable = true, name = baseName(filePath)): Contract.PickedFile {
  let size: number | null = null;
  try { size = statSync(filePath).size; } catch { /* size unknown */ }
  return desktopFile(filePath, name, guessMime(name), writable, size);
}

/** Where `path` of the directory `listed` leads (junctions and links resolved), when that is inside the `chosen` directory and does not
 *  hold `listed` itself, which would be a tree without an end; else undefined, as for a link to nothing. */
function inside(chosen: string, listed: string, path: string): string | undefined {
  try {
    const whole = (p: string): string => realpathSync(p).replace(/\\+$/, "") + "\\";
    const real = realpathSync(path), end = real.replace(/\\+$/, "") + "\\";
    return end.startsWith(whole(chosen)) && !whole(listed).startsWith(end) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** `chosen`: the directory the user picked, which no entry leads out of. */
function pickedDirectory(rootPath: string, writable: boolean, chosen = rootPath): Contract.PickedDirectory {
  const map = new Map<string, { name: string; kind: "file" | "directory" }>();
  const full = (name: string): string => rootPath.replace(/\\+$/, "") + "\\" + name;
  let nextId = 1;
  let closed = false;
  const check = (): void => { if (closed) throw new PlatformError("INTERNAL", new Error("PickedDirectory is closed")); };
  const close = async (): Promise<void> => { closed = true; map.clear(); };
  /** Looked at again: a junction may point elsewhere by now. */
  function lookup(id: string, kind: "file" | "directory"): { path: string; name: string } {
    check();
    const entry = map.get(id);
    const path = entry?.kind === kind ? inside(chosen, rootPath, full(entry.name)) : undefined;
    if (path === undefined) throw new PlatformError("UNSUPPORTED_OPTION");
    return { path, name: entry!.name };
  }
  return {
    close,
    [Symbol.asyncDispose]: close,
    entries(): AsyncIterable<Contract.DirectoryEntry> {
      return {
        [Symbol.asyncIterator]() {
          check();
          const names = readdirSync(rootPath);
          let idx = 0;
          return {
            async next(): Promise<IteratorResult<Contract.DirectoryEntry>> {
              check();
              while (idx < names.length) {
                const name = names[idx++]!;
                const target = inside(chosen, rootPath, full(name));
                if (target === undefined) continue;
                let kind: "file" | "directory" = "file";
                try {
                  const st = statSync(target);
                  kind = st.isDirectory() ? "directory" : "file";
                } catch { continue; }
                const id = "e" + String(nextId++);
                map.set(id, { name, kind });
                return { done: false, value: { id, name, kind } };
              }
              return { done: true, value: undefined };
            },
          };
        },
      };
    },
    async openFile(id: string): Promise<Contract.PickedFile> {
      const { path, name } = lookup(id, "file");
      return pickedFile(path, writable, name);
    },
    async openDirectory(id: string): Promise<Contract.PickedDirectory> {
      return pickedDirectory(lookup(id, "directory").path, writable, chosen);
    },
  };
}

async function openDialog(multiple: boolean, types?: Contract.FileType[]): Promise<Contract.PickedFile[] | null> {
  const show = ownedDialog();
  try {
    using dialog = await FileOpenDialog.create();
    const cur = await dialog.getOptions();
    const flags = cur | FILEOPENDIALOGOPTIONS.FOS_FORCEFILESYSTEM | FILEOPENDIALOGOPTIONS.FOS_FILEMUSTEXIST
      | FILEOPENDIALOGOPTIONS.FOS_NOCHANGEDIR | (multiple ? FILEOPENDIALOGOPTIONS.FOS_ALLOWMULTISELECT : 0);
    await dialog.setOptions(flags);
    const specs = toFilterSpecs(types);
    if (specs.length > 0) await dialog.setFileTypes(specs.length, specs);
    try {
      await show(dialog);
    } catch (err) {
      if (isCancelled(err)) return null;
      throw wrapError(err);
    }
    using results = await dialog.getResults();
    if (results === null) return null;
    const count = await results.getCount();
    const paths: string[] = [];
    for (let i = 0; i < count; i++) {
      using item = await results.getItemAt(i);
      if (item === null) continue;
      const path = await item.getDisplayName(SIGDN.SIGDN_FILESYSPATH);
      if (path !== null) paths.push(path);
    }
    return paths.length === 0 ? null : paths.map(path => pickedFile(path));
  } catch (err) {
    throw wrapError(err);
  }
}

export async function openFile(opts: Contract.OpenOptions = {}): Promise<Contract.PickedFile | null> {
  const files = await openDialog(false, opts.types);
  if (files === null) return null;
  await Promise.all(files.slice(1).map(f => f.close()));
  return files[0]!;
}
openFile satisfies typeof Contract.openFile;

export async function openFiles(opts: Contract.OpenOptions = {}): Promise<Contract.FileSelection | null> {
  const files = await openDialog(true, opts.types);
  return files === null ? null : selection(files);
}
openFiles satisfies typeof Contract.openFiles;

export async function openDirectory(opts?: { mode?: "read" | "readwrite" }): Promise<Contract.PickedDirectory | null> {
  const show = ownedDialog();
  try {
    using dialog = await FileOpenDialog.create();
    const cur = await dialog.getOptions();
    await dialog.setOptions(cur | FILEOPENDIALOGOPTIONS.FOS_PICKFOLDERS | FILEOPENDIALOGOPTIONS.FOS_FORCEFILESYSTEM
      | FILEOPENDIALOGOPTIONS.FOS_PATHMUSTEXIST | FILEOPENDIALOGOPTIONS.FOS_NOCHANGEDIR);
    try {
      await show(dialog);
    } catch (err) {
      if (isCancelled(err)) return null;
      throw wrapError(err);
    }
    using item = await dialog.getResult();
    const path = item === null ? null : await item.getDisplayName(SIGDN.SIGDN_FILESYSPATH);
    if (path === null) throw new PlatformError("INTERNAL", new Error("FileOpenDialog returned no directory path"));
    return pickedDirectory(path, opts?.mode === "readwrite");
  } catch (err) {
    throw wrapError(err);
  }
}
openDirectory satisfies typeof Contract.openDirectory;

export async function saveFile(opts: Contract.SaveOptions = {}): Promise<Contract.SavedFile | null> {
  const show = ownedDialog();
  try {
    using dialog = await FileSaveDialog.create();
    const cur = await dialog.getOptions();
    await dialog.setOptions(cur | FILEOPENDIALOGOPTIONS.FOS_OVERWRITEPROMPT | FILEOPENDIALOGOPTIONS.FOS_FORCEFILESYSTEM
      | FILEOPENDIALOGOPTIONS.FOS_NOCHANGEDIR);
    if (opts.suggestedName) await dialog.setFileName(opts.suggestedName);
    const specs = toFilterSpecs(opts.types);
    if (specs.length > 0) await dialog.setFileTypes(specs.length, specs);
    try {
      await show(dialog);
    } catch (err) {
      if (isCancelled(err)) return null;
      throw wrapError(err);
    }
    using item = await dialog.getResult();
    const targetPath = item === null ? null : await item.getDisplayName(SIGDN.SIGDN_FILESYSPATH);
    if (targetPath === null) throw new PlatformError("INTERNAL", new Error("FileSaveDialog returned no file path"));
    return await savedFile(targetPath, baseName(targetPath));
  } catch (err) {
    throw wrapError(err);
  }
}
saveFile satisfies typeof Contract.saveFile;

export async function exportFile(source: Contract.Source | Blob, opts: Contract.SaveOptions = {}): Promise<"written" | "submitted" | null> {
  const suggestedName = opts.suggestedName ?? (source as { readonly name?: string }).name;
  const saved = await saveFile(suggestedName === undefined ? opts : { ...opts, suggestedName });
  return saved === null ? null : exportTo(saved, source);
}
exportFile satisfies typeof Contract.exportFile;

export async function pickMedia(opts: Contract.MediaOptions = {}): Promise<Contract.FileSelection | null> {
  const wanted = opts.mediaTypes ?? ["image", "video"];
  const max = opts.maxItems ?? 1;
  if (!Number.isSafeInteger(max) || max < 1 || wanted.length === 0) throw new PlatformError("UNSUPPORTED_OPTION");
  const accept: Record<string, string[]> = {};
  if (wanted.includes("image")) accept["image/*"] = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
  if (wanted.includes("video")) accept["video/*"] = [".mp4", ".mkv", ".mov", ".webm", ".avi"];
  if (wanted.includes("audio")) accept["audio/*"] = [".mp3", ".wav", ".flac", ".ogg", ".m4a"];
  const files = await openDialog(max > 1, [{ description: "Media files", accept }]);
  if (files === null) return null;
  if (opts.maxItems !== undefined && files.length > opts.maxItems) {
    const keep = files.slice(0, opts.maxItems);
    const drop = files.slice(opts.maxItems);
    await Promise.all(drop.map(f => f.close()));
    return selection(keep);
  }
  return selection(files);
}
pickMedia satisfies typeof Contract.pickMedia;
