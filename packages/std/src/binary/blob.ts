// Web File API. Copy mutable BufferSources once at construction. Nested blobs and
// slices retain their byte source, including a file that has not been opened.
import { __PlatformObject, __fields, type __Shown } from "../values/platform.js";
import { Os, type StaticAsset } from "lith:internal:system";
import { f64, internal } from "lith:internal:core";
import { __bytesOfBufferSource, __utf8Encode } from "./buffer.js";
import { __rt_toString } from "../values/core.js";
import { Crypto$randomUUID } from "../crypto/crypto.js";
import { DOMException, RangeError, TypeError } from "../values/errors.js";
import { __utf8Decode } from "../text/text-encoding.js";
import { usv } from "../url/url-search-params.js";
import { __relIndex } from "../values/util.js";

export interface __FileRange {
  path: string;
  offset: number;
  length: number;
}

interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

class AssetSource implements ByteSource {
  #handle: StaticAsset;
  constructor(handle: StaticAsset) { this.#handle = handle; }
  get size(): number { return this.#handle.size; }
  async read(offset: number, length: number): Promise<Uint8Array> {
    return this.#handle.read(offset, length);
  }
}

class CallbackSource implements ByteSource {
  readonly size: number;
  #source: ByteSource;
  constructor(source: ByteSource) {
    this.#source = source;
    this.size = source.size;
    if (!Number.isSafeInteger(this.size) || this.size < 0) throw new RangeError("Invalid file size");
  }
  read(offset: number, length: number): Promise<Uint8Array> {
    return this.#source.read(offset, length);
  }
}

export interface __FileSource extends ByteSource {
  readonly path: string;
  // The size of a file that can be sent as a body; a path that is not a regular file throws.
  bodySize(): number;
  readonly lastModified: number;
}

function mediaType(type: unknown): string {
  if (type === undefined) return "";
  const s = __rt_toString(type);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32 || code > 126) return "";
  }
  return s.toLowerCase();
}

function lineFeeds(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

function nativeLines(text: string): string {
  const lines = lineFeeds(text);
  return Os.platform() === "windows" ? lines.replaceAll("\n", "\r\n") : lines;
}

// WebIDL `[Clamp] long long` (File API: slice(start, end)): NaN is 0, a fraction rounds to the nearest integer with ties to
// the even one (Node 26 agrees: slice(1.5) starts at 2, slice(2.5) at 2), infinities stay for the clamp to the size in __relIndex.
function __clampLongLong(x: number): number {
  const r = f64.nearest(x);
  return r !== r ? 0 : r;
}

// Reads a plan from its start on; the place is kept, so a long one is not walked again for every read.
class __PlanReader {
  #segments: __Segment[];
  #at = 0;
  #skip = 0;
  constructor(plan: __Plan) { this.#segments = plan.segments; }

  async read(length: number): Promise<Uint8Array> {
    let output: Uint8Array | null = null;
    let written = 0;
    while (written < length && this.#at < this.#segments.length) {
      const segment = this.#segments[this.#at]!;
      if (segment.length === 0) { this.#at++; continue; }
      const take = Math.min(segment.length - this.#skip, length - written);
      const source = segment.source;
      const from = segment.skip + this.#skip;
      let chunk: Uint8Array;
      if (source !== null) {
        chunk = await source.read(from, take);
        if (chunk.length > take) throw new RangeError("File read exceeded requested length");
        if (chunk.length === 0) break;
      } else if (take === length) chunk = segment.bytes!.slice(from, from + take);
      else chunk = segment.bytes!.subarray(from, from + take);
      // A short read leaves the rest of this segment for the next iteration.
      this.#skip += chunk.length;
      if (this.#skip === segment.length) { this.#at++; this.#skip = 0; }
      // A callback may reuse its buffer. Copy it before a byte stream can transfer it.
      if (chunk.length === length) return source instanceof CallbackSource ? new Uint8Array(chunk) : chunk;
      if (output === null) output = new Uint8Array(length);
      output.set(chunk, written);
      written += chunk.length;
    }
    if (written !== length) throw new DOMException("File ended before the requested range was read", "NotReadableError");
    return output ?? new Uint8Array(0);
  }
}

@internal
export class Blob extends __PlatformObject {
  #parts: (Uint8Array | Blob)[] = [];
  #hasDiskPart = false;
  #type: string;
  #start: number = 0;
  #end: number | undefined = undefined;
  protected __source: __FileSource | null = null;
  __selectedRange: __FileRange | null = null;
  #external: ByteSource | null = null;

  @internal static __fromAsset(handle: StaticAsset): Blob {
    const blob = new Blob([], { type: "application/octet-stream" });
    blob.#external = new AssetSource(handle);
    return blob;
  }

  @internal __isAsset(): boolean { return this.#external instanceof AssetSource; }

  @internal static __attachBytes(value: unknown, source: ByteSource): void {
    if (!(value instanceof Blob)) throw new TypeError("Expected a file");
    value.#external = new CallbackSource(source);
  }

  // FsFile inherits the ambient File type seen by user code. The implementation
  // owns the internal slot, which is deliberately absent from the public lib.
  @internal static __attachFile(value: unknown, source: __FileSource): void {
    if (!(value instanceof Blob)) throw new TypeError("Expected a file");
    value.__source = source;
  }

  constructor(parts?: Iterable<unknown>, options?: BlobPropertyBag) {
    super();
    const endings = options?.endings;
    if (endings !== undefined && endings !== "transparent" && endings !== "native") {
      throw new TypeError("Invalid Blob endings");
    }
    this.#type = mediaType(options?.type);
    if (parts === undefined) return;
    if (typeof parts === "string" || parts === null) throw new TypeError("Blob parts must be a sequence");
    for (const part of parts) {
      if (part instanceof Blob) {
        this.#parts.push(part);
        // Parts are immutable. A shared child contributes the same flag at every occurrence.
        if (part.__onDisk()) this.#hasDiskPart = true;
      } else {
        const bytes = __bytesOfBufferSource(part);
        if (bytes !== null) this.#parts.push(bytes);
        else {
          const text = __rt_toString(part);
          this.#parts.push(__utf8Encode(endings === "native" ? nativeLines(text) : text));
        }
      }
    }
  }

  get type(): string { return this.#type; }
  get "@@toStringTag"(): string { return "Blob"; }
  @internal override __shown(): __Shown { return __fields("Blob", ["size", this.size, "type", this.type]); }

  /** Whether some of the bytes are still in a file. */
  @internal __onDisk(): boolean {
    return this.__source !== null || this.#hasDiskPart;
  }
  /** For structuredClone; null: not possible. */
  @internal override __clone(): Blob | null { return this.__onDisk() ? null : this.slice(0, undefined, this.#type); }

  // Keep relative indices until observation, so even negative and chained
  // fs.file(...).slice(...) calls require no stat or open at construction.
  #windowIn(size: number): { offset: number; length: number } {
    const offset = __relIndex(this.#start, size);
    const end = this.#end === undefined ? size : __relIndex(this.#end, size);
    return { offset, length: end > offset ? end - offset : 0 };
  }

  // Each observation builds a fresh plan. All chunks and repeated slices of
  // one disk source share its size for that plan. Walk nested parts iteratively.
  #plan(): __Plan {
    const segments: __Segment[] = [];
    const open: __Open[] = [];
    let sizes: Map<ByteSource, number> | undefined;
    let blob: Blob = this;
    let part = 0;
    let first = 0; // where the segments of `blob` start
    let size = 0;
    for (;;) {
      const source: ByteSource | null = blob.#external === null ? blob.__source : blob.#external;
      if (source !== null) {
        if (blob !== this && blob.__source !== null) {
          sizes ??= new Map<ByteSource, number>();
          size = sizes.getOrInsertComputed(source, file => file.size);
        } else size = source.size;
        segments.push({ source, bytes: null, skip: 0, length: size });
      } else if (part < blob.#parts.length) {
        const next = blob.#parts[part++]!;
        if (next instanceof Blob) {
          open.push({ blob, part, first, size });
          blob = next;
          part = 0;
          first = segments.length;
          size = 0;
        } else {
          segments.push({ source: null, bytes: next, skip: 0, length: next.length });
          size += next.length;
        }
        continue;
      }
      const window = blob.#windowIn(size);
      if (window.length !== size) cut(segments, first, window.offset, window.length);
      const outer = open.pop();
      if (outer === undefined) return { segments, length: window.length };
      ({ blob, part, first } = outer);
      size = outer.size + window.length;
    }
  }

  get size(): number { return this.#plan().length; }

  slice(start = 0, end?: number, contentType = ""): Blob {
    const slice = new Blob([this], { type: contentType });
    slice.#start = __clampLongLong(+start);
    slice.#end = end === undefined ? undefined : __clampLongLong(+end);
    return slice;
  }

  // A contiguous disk interval can be handed to a transport without opening
  // the stream or materializing any of its bytes on the JS heap. The file's size
  // is observed once and every enclosing slice windows that same number. A path
  // that is not a regular file is not a body (the source throws), and so is a
  // slice of one.
  @internal __fileRange(): __FileRange | null {
    if (this.__selectedRange !== null) return this.__selectedRange;
    const slices: Blob[] = [];
    let blob: Blob = this;
    while (blob.__source === null) {
      if (blob.#parts.length !== 1) return null;
      const part: Blob | Uint8Array | undefined = blob.#parts[0];
      if (!(part instanceof Blob)) return null;
      if (blob.#start !== 0 || blob.#end !== undefined) slices.push(blob);
      blob = part;
    }
    const source = blob.__source;
    let offset = 0, length = source.bodySize();
    while (slices.length > 0) {
      const window = slices.pop()!.#windowIn(length);
      offset += window.offset;
      length = window.length;
    }
    return { path: source.path, offset, length };
  }

  async bytes(): Promise<Uint8Array> {
    const plan = this.#plan();
    return new __PlanReader(plan).read(plan.length);
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await this.bytes();
    return bytes.buffer as ArrayBuffer;
  }
  async text(): Promise<string> { return __utf8Decode(await this.bytes(), false); }
  stream(): ReadableStream<Uint8Array> {
    const blob = this;
    let reader: __PlanReader | null = null;
    let left = 0;
    let cancelled = false;
    return new ReadableStream<Uint8Array>({
      type: "bytes",
      async pull(controller: ReadableByteStreamController): Promise<void> {
        if (reader === null) {
          const plan = blob.#plan();
          reader = new __PlanReader(plan);
          left = plan.length;
        }
        const chunk = await reader.read(Math.min(65536, left));
        if (cancelled) return;
        const n = chunk.length;
        left -= n;
        if (n > 0) controller.enqueue(chunk);
        if (left === 0) {
          controller.close();
          controller.byobRequest?.respond(0); // a read that waits with its own buffer ends here
        }
      },
      cancel(): void { cancelled = true; },
    });
  }
}

interface __Segment {
  source: ByteSource | null;
  bytes: Uint8Array | null;
  skip: number;
  length: number;
}

interface __Plan {
  segments: __Segment[];
  length: number;
}

// A blob whose parts are being gone through: the next part, where its segments start and the bytes so far.
interface __Open {
  blob: Blob;
  part: number;
  first: number;
  size: number;
}

// Leaves `length` bytes from `offset` on of the segments from index `first` on.
function cut(segments: __Segment[], first: number, offset: number, length: number): void {
  let kept = first;
  let skip = offset;
  let left = length;
  for (let i = first; i < segments.length && left > 0; i++) {
    const segment = segments[i]!;
    if (skip >= segment.length) { skip -= segment.length; continue; }
    const take = Math.min(segment.length - skip, left);
    segments[kept++] = { source: segment.source, bytes: segment.bytes, skip: segment.skip + skip, length: take };
    left -= take;
    skip = 0;
  }
  segments.length = kept;
}

export class File extends Blob {
  #name: string;
  #modified: number | undefined;
  constructor(parts: Iterable<unknown>, fileName: string, options?: FilePropertyBag) {
    super(parts, options);
    this.#name = usv(fileName);
    const time = options?.lastModified;
    const modified = time === undefined ? Date.now() : +time;
    this.#modified = Number.isNaN(modified) ? 0 : modified;
  }
  @internal override __clone(): Blob | null {
    return this.__onDisk() ? null : new File([this], this.#name, { type: this.type, lastModified: this.lastModified });
  }
  get name(): string { return this.#name; }
  get lastModified(): number {
    return this.__source === null ? this.#modified! : this.__source.lastModified;
  }
  get webkitRelativePath(): string { return ""; }
  override get "@@toStringTag"(): string { return "File"; }
  @internal override __shown(): __Shown {
    return __fields("File", ["size", this.size, "type", this.type, "name", this.name, "lastModified", this.lastModified]);
  }
}

type Field = string | File;
type Entry = [string, Field];

function field(value: string | Blob, fileName: string | undefined): Field {
  if (!(value instanceof Blob)) {
    if (fileName !== undefined) throw new TypeError("Expected a Blob for the named file");
    return usv(value);
  }
  if (value instanceof File && fileName === undefined) return value;
  return new File([value], fileName === undefined ? "blob" : fileName, {
    type: value.type, lastModified: value instanceof File ? value.lastModified : Date.now(),
  });
}

function quoteName(name: string): string {
  return name.replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll('"', "%22");
}

export class FormData extends __PlatformObject {
  #entries: Entry[] = [];
  append(name: string, value: string | Blob, fileName?: string): void {
    this.#entries.push([usv(name), field(value, fileName)]);
  }
  set(name: string, value: string | Blob, fileName?: string): void {
    const key = usv(name);
    const entry: Entry = [key, field(value, fileName)];
    let found = false;
    for (let i = 0; i < this.#entries.length; i++) {
      if (this.#entries[i]![0] !== key) continue;
      if (found) this.#entries.splice(i--, 1);
      else { this.#entries[i] = entry; found = true; }
    }
    if (!found) this.#entries.push(entry);
  }
  delete(name: string): void {
    const key = usv(name);
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      if (this.#entries[i]![0] === key) this.#entries.splice(i, 1);
    }
  }
  get(name: string): Field | null {
    const key = usv(name);
    for (const entry of this.#entries) if (entry[0] === key) return entry[1];
    return null;
  }
  getAll(name: string): Field[] {
    const key = usv(name);
    const values: Field[] = [];
    for (const entry of this.#entries) if (entry[0] === key) values.push(entry[1]);
    return values;
  }
  has(name: string): boolean { return this.get(name) !== null; }
  forEach(callback: (this: unknown, value: Field, name: string, parent: FormData) => void, thisArg?: unknown): void {
    if (typeof callback !== "function") throw new TypeError("FormData.forEach requires a callback");
    for (const entry of this.#entries) callback.call(thisArg, entry[1], entry[0], this);
  }
  *entries(): IterableIterator<Entry> {
    for (const entry of this.#entries) yield [entry[0], entry[1]];
  }
  *keys(): IterableIterator<string> { for (const entry of this.#entries) yield entry[0]; }
  *values(): IterableIterator<Field> { for (const entry of this.#entries) yield entry[1]; }
  "@@iterator"(): IterableIterator<Entry> { return this.entries(); }
  get "@@toStringTag"(): string { return "FormData"; }
  @internal override __shown(): __Shown {
    const parts: unknown[] = [];
    for (const name of new Set(this.keys())) {
      const values = this.getAll(name);
      parts.push(name, values.length === 1 ? values[0] : values);
    }
    return __fields("FormData", parts, null);
  }

  // Snapshot the entry list at Request/Response construction. Binary parts
  // retain their Blob source; filenames cannot inject MIME headers.
  @internal __multipart(): Blob {
    const boundary = "----lith-" + Crypto$randomUUID();
    const parts: (string | Blob)[] = [];
    for (const entry of this.#entries) {
      const name = quoteName(lineFeeds(entry[0]).replaceAll("\n", "\r\n"));
      const header = "--" + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"';
      const value = entry[1];
      if (typeof value === "string") {
        parts.push(header + "\r\n\r\n" + lineFeeds(value).replaceAll("\n", "\r\n") + "\r\n");
      } else {
        const type = value.type || "application/octet-stream";
        parts.push(header + '; filename="' + quoteName(value.name) + '"\r\nContent-Type: ' + type + "\r\n\r\n");
        parts.push(value);
        parts.push("\r\n");
      }
    }
    parts.push("--" + boundary + "--\r\n");
    return new Blob(parts, { type: "multipart/form-data; boundary=" + boundary });
  }
}

export { Blob as __lib_Blob, File as __lib_File, FormData as __lib_FormData };
