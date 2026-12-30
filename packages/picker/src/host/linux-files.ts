// Files the portal handed back (their paths: plain paths of the user's files, or `/run/user/<uid>/doc/...` document-portal
// paths of a sandboxed app, both readable through the filesystem): PickedFile / PickedDirectory.
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { readdir, realpath, stat } from "lith:fs";
import { desktopFile } from "./desktop-file.js";
export { selection } from "./desktop-file.js";

const MIME: Readonly<Record<string, string>> = {
  txt: "text/plain", md: "text/markdown", html: "text/html", htm: "text/html", css: "text/css", csv: "text/csv", json: "application/json",
  xml: "application/xml", js: "text/javascript", pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
  heic: "image/heic", heif: "image/heif", jxl: "image/jxl", tif: "image/tiff", tiff: "image/tiff", ico: "image/vnd.microsoft.icon",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", opus: "audio/opus", aac: "audio/aac",
  mp4: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime", avi: "video/x-msvideo", m4v: "video/mp4", ogv: "video/ogg", "3gp": "video/3gpp",
};

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The type of a file whose extension says nothing. */
export const UNKNOWN_TYPE = "application/octet-stream";

function mimeOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? MIME[name.slice(dot + 1).toLowerCase()] : undefined) ?? UNKNOWN_TYPE;
}

/** `writable`: the user allowed writing it, not only reading. */
export async function pickedFile(path: string, writable = true, name = baseName(path)): Promise<Contract.PickedFile> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isFile()) throw new PlatformError("CORRUPT", `${path} is not a file`);
  return desktopFile(path, name, mimeOf(name), writable, info.size);
}

/** Where `path` of the directory `listed` leads, when that is inside the `chosen` directory and does not hold `listed` itself, which
 *  would be a tree without an end; else undefined, as for a link to nothing. */
async function inside(chosen: string, listed: string, path: string): Promise<string | undefined> {
  try {
    const [top, from, real] = (await Promise.all([chosen, listed, path].map(p => realpath(p)))).map(p => p.replace(/\/$/, "") + "/");
    return real!.startsWith(top!) && !from!.startsWith(real!) ? real!.slice(0, -1) : undefined;
  } catch {
    return undefined;
  }
}

/** `chosen`: the directory the user picked, which no entry leads out of. */
export function pickedDirectory(root: string, writable: boolean, chosen = root): Contract.PickedDirectory {
  const ids = new Map<string, { name: string; directory: boolean }>();
  const life = new AbortController();
  let next = 0;
  async function close(): Promise<void> { life.abort(); ids.clear(); }
  /** Looked at again: a link may point elsewhere by now. */
  async function lookup(id: string, directory: boolean): Promise<{ path: string; name: string }> {
    life.signal.throwIfAborted();
    const entry = ids.get(id);
    const path = entry?.directory === directory ? await inside(chosen, root, `${root}/${entry.name}`) : undefined;
    if (path === undefined) throw new PlatformError("UNSUPPORTED_OPTION");
    return { path, name: entry!.name };
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *entries(): AsyncGenerator<Contract.DirectoryEntry> {
      life.signal.throwIfAborted();
      for (const entry of await readdir(root, { withFileTypes: true })) {
        life.signal.throwIfAborted();
        let kind: { isDirectory(): boolean; isFile(): boolean } = entry;
        if (entry.isSymbolicLink()) {
          const target = await inside(chosen, root, `${root}/${entry.name}`);
          const info = target === undefined ? undefined : await stat(target, { throwIfNoEntry: false });
          if (info === undefined) continue;
          kind = info;
        }
        const directory = kind.isDirectory();
        if (!directory && !kind.isFile()) continue;
        const id = `e${++next}`;
        ids.set(id, { name: entry.name, directory });
        yield { id, name: entry.name, kind: directory ? "directory" : "file" };
      }
    },
    async openFile(id: string): Promise<Contract.PickedFile> {
      const { path, name } = await lookup(id, false);
      return pickedFile(path, writable, name);
    },
    async openDirectory(id: string): Promise<Contract.PickedDirectory> { return pickedDirectory((await lookup(id, true)).path, writable, chosen); },
  };
}
