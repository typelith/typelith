// Local paths from the Linux portal and the macOS panels.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { readdir, realpath, stat, type Stats } from "lith:fs";
import { basename, dirname } from "lith:path";
import { desktopFile } from "./desktop-file.js";

const MIME: Readonly<Record<string, string>> = {
  txt: "text/plain", md: "text/markdown", html: "text/html", htm: "text/html", css: "text/css", csv: "text/csv", json: "application/json",
  xml: "application/xml", js: "text/javascript", pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
  heic: "image/heic", heif: "image/heif", jxl: "image/jxl", tif: "image/tiff", tiff: "image/tiff", ico: "image/vnd.microsoft.icon",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", opus: "audio/opus", aac: "audio/aac",
  mp4: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime", avi: "video/x-msvideo", m4v: "video/mp4", ogv: "video/ogg", "3gp": "video/3gpp",
};

/** The type of a file whose extension says nothing. */
export const UNKNOWN_TYPE = "application/octet-stream";

function mimeOf(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return Object.hasOwn(MIME, extension) ? MIME[extension]! : UNKNOWN_TYPE;
}

/** `writable`: the user allowed writing it, not only reading. */
export async function pickedFile(path: string, writable = true, name = basename(path)): Promise<Contract.PickedFile> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isFile()) throw new PlatformError("CORRUPT", `${path} is not a file`);
  return desktopFile(path, name, mimeOf(name), writable, info.size);
}

interface Target { path: string; info: Stats }

/** One real path is one directory: a network file system may give it another inode number later. APFS has several spellings for one path,
 * which only the inode number tells; above 2^53 it is rounded and tells nothing. */
function same(a: Target, b: Target): boolean {
  return a.path === b.path || (Number.isSafeInteger(a.info.ino) && a.info.ino === b.info.ino && a.info.dev === b.info.dev);
}

/** Both paths are absolute real paths. Only the ancestor at the same depth can be this directory. */
async function contains(directory: Target, path: string): Promise<boolean> {
  const depth = (real: string): number => real === "/" ? 0 : real.split("/").length - 1;
  const levels = depth(path) - depth(directory.path);
  if (levels < 0) return false;
  for (let i = 0; i < levels; i++) path = dirname(path);
  return same(directory, { path, info: await stat(path) });
}

/** A link to an ancestor would give entries() a tree without an end. */
async function inside(chosen: Target, listed: string, path: string): Promise<Target | undefined> {
  try {
    const real = await realpath(path);
    const info = await stat(real);
    if (!await contains(chosen, dirname(real))) return undefined;
    const target = { path: real, info };
    if (info.isDirectory() && await contains(target, listed)) return undefined;
    return target;
  } catch {
    return undefined;
  }
}

export async function pickedDirectory(path: string, writable: boolean): Promise<Contract.PickedDirectory> {
  const root = await realpath(path).catch(() => undefined);
  const info = root === undefined ? undefined : await stat(root).catch(() => undefined);
  if (root === undefined || !info?.isDirectory()) throw new PlatformError("CORRUPT", `${path} is not a directory`);
  return directoryLease({ path: root, info }, writable);
}

function directoryLease(current: Target, writable: boolean, chosen = current): Contract.PickedDirectory {
  const root = current.path;
  const ids = new Map<string, { name: string; directory: boolean }>();
  const life = new AbortController();
  let next = 0;
  async function close(): Promise<void> { life.abort(); ids.clear(); }
  async function check(): Promise<void> {
    life.signal.throwIfAborted();
    const path = await realpath(root).catch(() => undefined);
    if (path === undefined || !same(current, { path, info: await stat(path) })) throw new PlatformError("UNSUPPORTED_OPTION", "the directory changed");
  }
  /** Looked at again because a link may point elsewhere by now. */
  async function lookup(id: string, directory: boolean): Promise<Target & { name: string }> {
    await check();
    const entry = ids.get(id);
    if (entry?.directory !== directory) throw new PlatformError("UNSUPPORTED_OPTION");
    const target = await inside(chosen, root, `${root}/${entry.name}`);
    if (!target || !(directory ? target.info.isDirectory() : target.info.isFile())) throw new PlatformError("UNSUPPORTED_OPTION");
    return { ...target, name: entry.name };
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *entries(): AsyncGenerator<Contract.DirectoryEntry> {
      await check();
      for (const entry of await readdir(root, { withFileTypes: true })) {
        life.signal.throwIfAborted();
        let kind: { isDirectory(): boolean; isFile(): boolean } = entry;
        if (entry.isSymbolicLink()) {
          const target = await inside(chosen, root, `${root}/${entry.name}`);
          if (target === undefined) continue;
          kind = target.info;
        }
        const directory = kind.isDirectory();
        if (!directory && !kind.isFile()) continue;
        const id = `e${++next}`;
        ids.set(id, { name: entry.name, directory });
        yield { id, name: entry.name, kind: directory ? "directory" : "file" };
      }
    },
    async openFile(id: string): Promise<Contract.PickedFile> {
      const { path, name, info } = await lookup(id, false);
      // A file lease can outlive its directory and reopens the path for every read or save.
      return desktopFile(path, name, mimeOf(name), writable, info.size, async () => {
        const now = await inside(chosen, root, path);
        if (!now?.info.isFile()) throw new PlatformError("UNSUPPORTED_OPTION");
      });
    },
    async openDirectory(id: string): Promise<Contract.PickedDirectory> {
      return directoryLease(await lookup(id, true), writable, chosen);
    },
  };
}
