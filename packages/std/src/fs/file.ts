// File-backed Blob source. No stat, open or read until the caller observes
// metadata or consumes a range. File bytes only cross at the requested offsets.
import { Error } from "../values/errors.js";
import { Fs, Os } from "lith:internal:system";
import { Blob as RuntimeBlob, type __FileSource } from "../binary/blob.js";
import { __pathOf } from "../url/file-url.js";
import { basename, win32 } from "../lith/path.js";

class DiskSource implements __FileSource {
  readonly path: string;
  #modified: number | undefined;
  constructor(path: string, modified?: number) {
    this.path = path;
    this.#modified = modified;
  }
  get size(): number { return Fs.statSync(this.path, true).size; }
  bodySize(): number {
    const stat = Fs.statSync(this.path, true);
    if (!stat.isFile()) throw Error.fromNative("EISDIR: not a regular file, read '" + this.path + "'", "Error", "EISDIR");
    return stat.size;
  }
  get lastModified(): number {
    return this.#modified === undefined ? Math.trunc(Fs.statSync(this.path, true).mtimeMs) : this.#modified;
  }
  read(offset: number, length: number): Promise<Uint8Array> {
    return Fs.readRange(this.path, offset, length);
  }
}

export class FsFile extends File {
  constructor(path: string, options?: FilePropertyBag) {
    super([], Os.platform() === "windows" ? win32.basename(path) : basename(path), options);
    RuntimeBlob.__attachFile(this, new DiskSource(path, options?.lastModified));
  }
  async json<T = unknown>(): Promise<T> { return JSON.parse<T>(await this.text()); }
}

/** Each read or HTTP body takes the current size once. A stream does so on its first pull.
 *  Growth beyond the planned range is ignored. Early EOF fails a read with NotReadableError.
 *  Subsequent reads, including reads of slices, use the new size. */
export function file(path: string | URL, options?: FilePropertyBag): FsFile {
  return new FsFile(__pathOf(path), options);
}

/** Snapshot the metadata, then read only the requested ranges. After a short read,
 *  read is called again at the next offset for the remaining bytes. Returning zero
 *  bytes early causes NotReadableError. Returning more than length causes RangeError. */
export function fileFrom(source: {
  name: string; type?: string; size: number; lastModified: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}): File {
  const result = new File([], source.name, { type: source.type ?? "", lastModified: source.lastModified });
  RuntimeBlob.__attachBytes(result, source);
  return result;
}
