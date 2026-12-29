// lith:fs — file system access with node:fs / node:fs/promises names. Failures throw or reject
// with Node's error messages (crates/lith-io/src/fs/error.rs). `import * as fs from "lith:fs"`.
import { decodeDirents } from "../fs/dirents.js";
import { Error as RtError } from "../values/errors.js";
import { __fileReadable, __fileWritable } from "../streams/file-streams.js";
import { Fs, type DirectoryChange, type DirentBatch, type DirectoryWatcher, type FileDescriptor } from "lith:internal:system";
import { __pathOf as nameOf } from "../url/file-url.js";
import { __utf8Decode } from "../text/text-encoding.js";
import { __bytesOf } from "../binary/bytes-util.js";
export { FsFile, file, fileFrom } from "../fs/file.js";
export type { GlobOptions, GlobDirentOptions } from "../fs/glob.js";
export { globSync, glob } from "../fs/glob.js";

export type PathLike = string | URL;

type Encoding = "utf8" | "utf-8";
type TextOptions = Encoding | { encoding: Encoding };
type ByteOptions = null | { encoding?: null };
function decodeText(options?: TextOptions | ByteOptions): boolean {
  const encoding = typeof options === "string" ? options : options?.encoding;
  if (encoding === undefined || encoding === null) return false;
  if (encoding !== "utf8" && encoding !== "utf-8") throw new TypeError("Unsupported encoding: " + encoding);
  return true;
}

export function readFile(path: PathLike, options?: ByteOptions): Promise<Uint8Array>;
export function readFile(path: PathLike, options: TextOptions): Promise<string>;
export async function readFile(path: PathLike, options?: TextOptions | ByteOptions): Promise<Uint8Array | string> {
  const text = decodeText(options);
  const bytes = await Fs.readBytes(nameOf(path));
  return text ? __utf8Decode(bytes, true) : bytes;
}

export function readFileSync(path: PathLike, options?: ByteOptions): Uint8Array;
export function readFileSync(path: PathLike, options: TextOptions): string;
export function readFileSync(path: PathLike, options?: TextOptions | ByteOptions): Uint8Array | string {
  const text = decodeText(options);
  const bytes = Fs.readBytesSync(nameOf(path));
  return text ? __utf8Decode(bytes, true) : bytes;
}

export async function unlink(path: PathLike): Promise<void> {
  return Fs.unlink(nameOf(path));
}

export interface ReadStreamOptions {
  /** The largest chunk in bytes (default 65536). */
  chunkSize?: number;
}

export interface WriteStreamOptions {
  /** Append instead of truncating. */
  append?: boolean;
}

/** The file as a stream of Uint8Array chunks; it reads only as far as the consumer pulls. Failures (including a missing
 *  file) error the stream, with the same messages as readFile. */
export function readStream(path: PathLike, options?: ReadStreamOptions): ReadableStream<Uint8Array> {
  return __fileReadable(nameOf(path), options === undefined ? undefined : options.chunkSize);
}

/** A sink that creates or truncates the file (appends with `append`). A write resolves once the bytes are in the file;
 *  close() flushes it. */
export function writeStream(path: PathLike, options?: WriteStreamOptions): WritableStream<Uint8Array> {
  return __fileWritable(nameOf(path), options !== undefined && options.append === true);
}

// ---- Synchronous functions (node:fs *Sync) and the remaining asynchronous ones (node:fs/promises) ------------------
// Rust side: crates/lith/src/rt/fs.rs → crates/lith-io/src/fs/blocking.rs (std::fs; the async ones on the blocking pool).

/** What `statSync` / `stat` return: Node's `fs.Stats` numbers (times in milliseconds since the epoch with the
 *  sub-millisecond part as a fraction, like Node's `mtimeMs`). No `Date` fields (`mtime` …) and no bigint form. */
export class Stats {
  dev: number;
  ino: number;
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  rdev: number;
  size: number;
  blksize: number;
  blocks: number;
  atimeMs: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;

  constructor() {
    this.dev = 0;
    this.ino = 0;
    this.mode = 0;
    this.nlink = 0;
    this.uid = 0;
    this.gid = 0;
    this.rdev = 0;
    this.size = 0;
    this.blksize = 0;
    this.blocks = 0;
    this.atimeMs = 0;
    this.mtimeMs = 0;
    this.ctimeMs = 0;
    this.birthtimeMs = 0;
  }

  isFile(): boolean { return (this.mode & 0o170000) === 0o100000; }
  isDirectory(): boolean { return (this.mode & 0o170000) === 0o040000; }
  isSymbolicLink(): boolean { return (this.mode & 0o170000) === 0o120000; }
  isFIFO(): boolean { return (this.mode & 0o170000) === 0o010000; }
  isSocket(): boolean { return (this.mode & 0o170000) === 0o140000; }
  isCharacterDevice(): boolean { return (this.mode & 0o170000) === 0o020000; }
  isBlockDevice(): boolean { return (this.mode & 0o170000) === 0o060000; }
}

/** What `statfsSync` / `statfs` return: the room on the file system a path is on, in blocks of `bsize` bytes (Node's `fs.StatFs`; no bigint
 *  form: the option `bigint` does not exist). `bavail` is what this user can still use. `type` is 0 but on Linux and Android, `files` and
 *  `ffree` are 0 on Windows. */
export class StatFs {
  type: number;
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
  files: number;
  ffree: number;

  constructor() {
    this.type = 0;
    this.bsize = 0;
    this.blocks = 0;
    this.bfree = 0;
    this.bavail = 0;
    this.files = 0;
    this.ffree = 0;
  }
}

/** A directory entry of `readdirSync` (Node's `readdirSync(path, { withFileTypes: true })`): the type of the entry
 *  itself, symbolic links are not followed. */
export class Dirent {
  name: string;
  /** The directory that was read, as given (Node's `parentPath`). */
  parentPath: string;
  #file: boolean;
  #directory: boolean;
  #symbolicLink: boolean;

  constructor(name: string, parentPath: string, file: boolean, directory: boolean, symbolicLink: boolean) {
    this.name = name;
    this.parentPath = parentPath;
    this.#file = file;
    this.#directory = directory;
    this.#symbolicLink = symbolicLink;
  }

  isFile(): boolean { return this.#file; }
  isDirectory(): boolean { return this.#directory; }
  isSymbolicLink(): boolean { return this.#symbolicLink; }
}

export interface StatOptions {
  /** false: a missing entry (ENOENT / ENOTDIR) gives undefined instead of throwing. Default true. */
  throwIfNoEntry?: boolean;
}

export interface MakeDirectoryOptions {
  /** Create missing parents too; an existing directory is then not an error. */
  recursive?: boolean;
  /** Permissions of the directories this creates, less the umask (default 0o777). Windows ignores it. */
  mode?: number;
}

export interface RmOptions {
  /** Remove directories and their contents. */
  recursive?: boolean;
  /** A missing path is not an error. */
  force?: boolean;
}

export interface RenameOptions {
  /** Default true. With false the OS atomically refuses an existing destination (EEXIST).
   *  If the platform or file system cannot guarantee this, the operation fails with ENOTSUP. */
  replace?: boolean;
}

function missingStat(error: unknown, options?: StatOptions): undefined {
  const code = (error as { code?: string }).code;
  if (options?.throwIfNoEntry === false && (code === "ENOENT" || code === "ENOTDIR")) return undefined;
  throw error;
}

function direntsOf(batch: DirentBatch, path: string): Dirent[] {
  const out: Dirent[] = [];
  for (const entry of decodeDirents(batch, path)) out.push(entry);
  return out;
}

/** UTF-8 only. An explicit flag overrides the default ("w" for write, "a" for append).
 * "wx" fails with EEXIST if the path already exists, including a dangling symlink. */
export interface WriteFileOptions {
  encoding?: "utf8" | "utf-8";
  /** Write a new file and rename it over the path: a reader, and a crash, see the old content or the new one. A file that
   *  is already there keeps its permissions, and its owner where the system allows; a symbolic link stays, and the file
   *  it names is written. */
  atomic?: boolean;
  flag?: "w" | "wx" | "a";
  /** Permissions of the file if this creates it, less the umask (default 0o666). On Windows only the owner's write bit counts. */
  mode?: number;
}

/** Permission bits as Node takes them. */
function modeOf(options: { mode?: number } | string | undefined, fallback: number): number {
  const mode = typeof options === "object" ? options.mode : undefined;
  if (mode === undefined) return fallback;
  if (!Number.isInteger(mode) || mode < 0 || mode > 0xffffffff) throw new RangeError("Invalid file mode: " + String(mode));
  return mode;
}

function writeFlag(options: "utf8" | "utf-8" | WriteFileOptions | undefined, append: boolean): string {
  const encoding = typeof options === "string" ? options : options?.encoding;
  if (encoding !== undefined && encoding !== "utf8" && encoding !== "utf-8") {
    throw new TypeError(`lith:fs supports only the utf8 encoding, got ${JSON.stringify(encoding)}`);
  }
  const flag = typeof options === "object" ? options.flag : undefined;
  if (flag !== undefined && flag !== "w" && flag !== "wx" && flag !== "a") {
    throw new TypeError(`Invalid file flag: ${String(flag)}`);
  }
  const mode = flag === undefined ? (append ? "a" : "w") : flag;
  if (typeof options === "object" && options.atomic) {
    if (mode !== "w") throw new TypeError("Atomic writes require flag w");
    return "atomic";
  }
  return mode;
}

/** Create or truncate the file and write `data` (a string as UTF-8). `options` is accepted for Node compatibility
 *  (`writeFileSync(p, s, "utf8")`); see WriteFileOptions. */
export function writeFileSync(path: PathLike, data: string | Uint8Array, options?: "utf8" | "utf-8" | WriteFileOptions): void {
  const flag = writeFlag(options, false);
  if (flag === "atomic") Fs.replaceSync(nameOf(path), __bytesOf(data), modeOf(options, 0o666));
  else Fs.writeBytesSync(nameOf(path), __bytesOf(data), flag === "a", flag === "wx", modeOf(options, 0o666));
}

export async function writeFile(path: PathLike, data: string | Uint8Array, options?: Encoding | WriteFileOptions): Promise<void> {
  const flag = writeFlag(options, false);
  await Fs.writeBytes(nameOf(path), __bytesOf(data), flag === "a", flag === "atomic", flag === "wx", modeOf(options, 0o666));
}

/** Create the file if needed and append `data`. `options` is as for writeFileSync. */
export function appendFileSync(path: PathLike, data: string | Uint8Array, options?: "utf8" | "utf-8" | WriteFileOptions): void {
  const flag = writeFlag(options, true);
  if (flag === "atomic") Fs.replaceSync(nameOf(path), __bytesOf(data), modeOf(options, 0o666));
  else Fs.writeBytesSync(nameOf(path), __bytesOf(data), flag === "a", flag === "wx", modeOf(options, 0o666));
}

export async function appendFile(path: PathLike, data: string | Uint8Array, options?: Encoding | WriteFileOptions): Promise<void> {
  const flag = writeFlag(options, true);
  await Fs.writeBytes(nameOf(path), __bytesOf(data), flag === "a", flag === "atomic", flag === "wx", modeOf(options, 0o666));
}

/** Whether the path exists (following symbolic links); never throws. */
export function existsSync(path: PathLike): boolean {
  return Fs.existsSync(nameOf(path));
}

/** The entry's facts, following symbolic links. With `{ throwIfNoEntry: false }` a missing entry gives undefined. */
export function statSync(path: PathLike, options?: { throwIfNoEntry?: true }): Stats;
export function statSync(path: PathLike, options?: StatOptions): Stats | undefined;
export function statSync(path: PathLike, options?: StatOptions): Stats | undefined {
  try { return Fs.statSync(nameOf(path), true); }
  catch (error) { return missingStat(error, options); }
}

/** statSync about a symbolic link itself. */
export function lstatSync(path: PathLike, options?: { throwIfNoEntry?: true }): Stats;
export function lstatSync(path: PathLike, options?: StatOptions): Stats | undefined;
export function lstatSync(path: PathLike, options?: StatOptions): Stats | undefined {
  try { return Fs.statSync(nameOf(path), false); }
  catch (error) { return missingStat(error, options); }
}

/** Create a directory. With `{ recursive: true }` also the missing parents, an existing directory is fine, and the result is
 *  the first directory created (written as a prefix of `path`; undefined when none was). */
export function mkdirSync(path: PathLike, options?: MakeDirectoryOptions): string | undefined {
  return Fs.makeDirectorySync(nameOf(path), options !== undefined && options.recursive === true, modeOf(options, 0o777));
}

export function readdirSync(path: PathLike, options: { withFileTypes: true }): Dirent[];
export function readdirSync(path: PathLike, options?: { withFileTypes?: false }): string[];
export function readdirSync(path: PathLike, options?: { withFileTypes?: boolean }): Dirent[] | string[] {
  const p = nameOf(path);
  return options?.withFileTypes ? direntsOf(Fs.readDirectoryEntriesSync(p), p) : Fs.readDirectorySync(p);
}

export function readdir(path: PathLike, options: { withFileTypes: true }): Promise<Dirent[]>;
export function readdir(path: PathLike, options?: { withFileTypes?: false }): Promise<string[]>;
export async function readdir(path: PathLike, options?: { withFileTypes?: boolean }): Promise<Dirent[] | string[]> {
  const p = nameOf(path);
  if (options?.withFileTypes) return direntsOf(await Fs.readDirectoryEntries(p), p);
  return Fs.readDirectory(p);
}

/** Remove a file or symbolic link; a directory needs `{ recursive: true }`. `{ force: true }` ignores a missing path. */
export function rmSync(path: PathLike, options?: RmOptions): void {
  const recursive = options !== undefined && options.recursive === true;
  const force = options !== undefined && options.force === true;
  Fs.removeSync(nameOf(path), recursive, force);
}

/** Remove an empty directory. */
export function rmdirSync(path: PathLike): void {
  Fs.removeDirectorySync(nameOf(path));
}

/** Remove a file. */
export function unlinkSync(path: PathLike): void {
  Fs.unlinkSync(nameOf(path));
}

/** Create a hard link without replacing an existing destination. */
export function linkSync(from: PathLike, to: PathLike): void {
  Fs.linkSync(nameOf(from), nameOf(to));
}

/** Atomically swap two existing files or directories. Fails with ENOTSUP on Windows and unsupported file systems. */
export function exchangeSync(a: PathLike, b: PathLike): void {
  Fs.exchangeSync(nameOf(a), nameOf(b));
}

/** Move a file or directory. By default an existing file at `to` is replaced. */
export function renameSync(from: PathLike, to: PathLike, options?: RenameOptions): void {
  if (options?.replace === false) return Fs.renameNoReplaceSync(nameOf(from), nameOf(to));
  Fs.renameSync(nameOf(from), nameOf(to));
}

export interface CopyFileOptions {
  /** Fail with EEXIST if the destination already exists, including a dangling symlink. */
  exclusive?: boolean;
  /** Try a copy-on-write clone on Linux or macOS. Fall back to a normal copy elsewhere or if cloning fails. */
  reflink?: "auto";
}

/** Copy contents and permission bits, replacing `to` unless exclusive creation was requested. */
export function copyFileSync(from: PathLike, to: PathLike, options?: CopyFileOptions): void {
  Fs.copyFileSync(nameOf(from), nameOf(to), options?.exclusive === true, options?.reflink === "auto");
}

/** The canonical absolute path: `.` / `..` resolved lexically first, then symbolic links (Node's realpathSync). */
export function realpathSync(path: PathLike): string {
  return Fs.realPathSync(nameOf(path));
}

/** The room on the file system that `path` is on. */
export function statfsSync(path: PathLike): StatFs {
  return Fs.statfsSync(nameOf(path));
}
/** statfsSync, without blocking (node:fs/promises `statfs`). */
export async function statfs(path: PathLike): Promise<StatFs> {
  return Fs.statfs(nameOf(path));
}

/** Set the access and modification times, in seconds since the epoch (fractions allowed; no Date form). */
export function utimesSync(path: PathLike, atime: number, mtime: number): void {
  Fs.setTimesSync(nameOf(path), atime, mtime);
}

/** statSync, without blocking (node:fs/promises `stat`). */
export function stat(path: PathLike, options?: { throwIfNoEntry?: true }): Promise<Stats>;
export function stat(path: PathLike, options?: StatOptions): Promise<Stats | undefined>;
export async function stat(path: PathLike, options?: StatOptions): Promise<Stats | undefined> {
  try { return await Fs.stat(nameOf(path), true); }
  catch (error) { return missingStat(error, options); }
}

/** lstatSync, without blocking. */
export function lstat(path: PathLike, options?: { throwIfNoEntry?: true }): Promise<Stats>;
export function lstat(path: PathLike, options?: StatOptions): Promise<Stats | undefined>;
export async function lstat(path: PathLike, options?: StatOptions): Promise<Stats | undefined> {
  try { return await Fs.stat(nameOf(path), false); }
  catch (error) { return missingStat(error, options); }
}

/** mkdirSync, without blocking. */
export async function mkdir(path: PathLike, options?: MakeDirectoryOptions): Promise<string | undefined> {
  return Fs.makeDirectory(nameOf(path), options !== undefined && options.recursive === true, modeOf(options, 0o777));
}

/** rmSync, without blocking. */
export async function rm(path: PathLike, options?: RmOptions): Promise<void> {
  const recursive = options !== undefined && options.recursive === true;
  const force = options !== undefined && options.force === true;
  return Fs.remove(nameOf(path), recursive, force);
}

/** rmdirSync, without blocking. */
export async function rmdir(path: PathLike): Promise<void> {
  return Fs.removeDirectory(nameOf(path));
}

/** exchangeSync, without blocking. */
export async function exchange(a: PathLike, b: PathLike): Promise<void> {
  return Fs.exchange(nameOf(a), nameOf(b));
}

/** renameSync, without blocking. */
export async function rename(from: PathLike, to: PathLike, options?: RenameOptions): Promise<void> {
  if (options?.replace === false) return Fs.renameNoReplace(nameOf(from), nameOf(to));
  return Fs.rename(nameOf(from), nameOf(to));
}

/** copyFileSync, without blocking. */
export async function copyFile(from: PathLike, to: PathLike, options?: CopyFileOptions): Promise<void> {
  return Fs.copyFile(nameOf(from), nameOf(to), options?.exclusive === true, options?.reflink === "auto");
}

/** realpathSync, without blocking; resolves through the OS (a failure says `realpath 'x'`, like node:fs/promises). */
export async function realpath(path: PathLike): Promise<string> {
  return Fs.realPath(nameOf(path));
}

/** watch's options. */
export interface WatchOptions {
  /** A directory: everything below it (true) or the directory and its direct entries only (default false, as Node). */
  recursive?: boolean;
  /** Milliseconds over which the events of one path are merged into one (default 0: none, as Node). */
  debounce?: number;
}

/** One change (node:fs's watch event). */
export interface WatchEvent {
  /** "rename": an entry appeared or disappeared; "change": a file's contents or metadata changed. */
  eventType: "rename" | "change";
  /** The entry relative to the watched directory ("sub/a.ts" when recursive); for a watched file, its name. */
  filename: string;
}

/** What `watch` returns: an async iterator of the changes (one `for await` at a time) that can also be closed from outside. */
export interface FsWatcher extends AsyncIterableIterator<WatchEvent>, Disposable {
  /** The next change (waits for one); done once closed. */
  next(): Promise<IteratorResult<WatchEvent>>;
  /** Close (what `break` out of a `for await` calls). */
  return(): Promise<IteratorResult<WatchEvent>>;
  /** Stop watching: a pending next() and every later one resolve as done. A watcher keeps the program running until it is
   *  closed, as Node's fs.watch does. */
  close(): void;
}

class Watcher implements FsWatcher {
  #handle: DirectoryWatcher | null = null;
  #closed = false;
  #queue: WatchEvent[] = [];
  #waiters: ((r: IteratorResult<WatchEvent>) => void)[] = [];
  constructor(path: string, options: WatchOptions | undefined) {
    const recursive = options !== undefined && options.recursive === true;
    const debounce = options === undefined || options.debounce === undefined ? 0 : options.debounce;
    this.#handle = Fs.watch(nameOf(path), recursive, debounce, (c: DirectoryChange): void => {
      this.#deliver({ eventType: c.eventType === "change" ? "change" : "rename", filename: c.filename });
    });
  }
  #deliver(event: WatchEvent): void {
    if (this.#closed) return;
    const w = this.#waiters.shift();
    if (w !== undefined) w({ value: event, done: false });
    else this.#queue.push(event);
  }
  next(): Promise<IteratorResult<WatchEvent>> {
    const e = this.#queue.shift();
    if (e !== undefined) return Promise.resolve({ value: e, done: false });
    if (this.#closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise<IteratorResult<WatchEvent>>((resolve) => {
      this.#waiters.push(resolve);
    });
  }
  return(): Promise<IteratorResult<WatchEvent>> {
    this.close();
    return Promise.resolve({ value: undefined, done: true });
  }
  [Symbol.dispose](): void { this.close(); }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue.length = 0;
    const h = this.#handle;
    this.#handle = null;
    if (h !== null) h.close();
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const r of waiters) r({ value: undefined, done: true });
  }
  [Symbol.asyncIterator](): FsWatcher {
    return this;
  }
}

/** Changes to `path` (a directory or a file): Node's fs.watch as an async iterator. Watching starts now (changes before the
 *  first next() are kept); a path that cannot be watched throws Node's error (`ENOENT: no such file or directory, watch 'x'`).
 *  The events come from FSEvents (macOS) / inotify (Linux): how many events one change makes is the OS's (as with Node), what
 *  changed is not. */
export function watch(path: PathLike, options?: WatchOptions): FsWatcher {
  return new Watcher(nameOf(path), options);
}

const TEMP_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Node's `mkdtempSync(prefix)`: create a new directory named `prefix` + six random characters and return its path. The
 *  directory gets the default mode (umask applies), not mkdtemp(3)'s 0700. */
export function mkdtempSync(prefix: string): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    const name = temporaryName(prefix);
    if (existsSync(name)) continue;
    try {
      mkdirSync(name);
      return name;
    } catch (e) {
      // lost a race for the same name: try another; anything else (a missing parent, no permission) is the caller's
      if (!existsSync(name)) throw e;
    }
  }
  throw new Error("mkdtempSync: could not create a unique directory for prefix " + prefix);
}

export async function link(from: PathLike, to: PathLike): Promise<void> {
  return Fs.link(nameOf(from), nameOf(to));
}
export function symlinkSync(target: PathLike, path: PathLike): void {
  Fs.symbolicLinkSync(nameOf(target), nameOf(path));
}
export async function symlink(target: PathLike, path: PathLike): Promise<void> {
  return Fs.symbolicLink(nameOf(target), nameOf(path));
}
export function readlinkSync(path: PathLike): string { return Fs.readLinkSync(nameOf(path)); }
export async function readlink(path: PathLike): Promise<string> { return Fs.readLink(nameOf(path)); }
export function chmodSync(path: PathLike, mode: number): void { Fs.changeModeSync(nameOf(path), mode); }
export async function chmod(path: PathLike, mode: number): Promise<void> { return Fs.changeMode(nameOf(path), mode); }
export async function utimes(path: PathLike, atime: number, mtime: number): Promise<void> {
  return Fs.setTimes(nameOf(path), atime, mtime);
}

export async function mkdtemp(prefix: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const name = temporaryName(prefix);
    try {
      await mkdir(name);
      return name;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    }
  }
  throw new Error("mkdtemp: could not create a unique directory for prefix " + prefix);
}

function temporaryName(prefix: string): string {
  let name = prefix;
  for (let i = 0; i < 6; i++) name += TEMP_CHARS.charAt(Math.floor(Math.random() * TEMP_CHARS.length));
  return name;
}

function checkWindow(bytes: Uint8Array, offset: number, length: number, position: number | null): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
      offset + length > bytes.length || (position !== null && (!Number.isSafeInteger(position) || position < 0))) {
    throw new RangeError("Invalid file position or buffer range");
  }
}

export interface FileHandle extends AsyncDisposable {
  /** Borrowed Unix descriptor. Always -1 on Windows and -1 once closed. */
  readonly fd: number;
  read(buffer: Uint8Array, offset?: number, length?: number, position?: number | null): Promise<{ bytesRead: number, buffer: Uint8Array }>;
  write(buffer: Uint8Array, offset?: number, length?: number, position?: number | null): Promise<{ bytesWritten: number, buffer: Uint8Array }>;
  /** Resolves when what was written is on the disk (fsync). */
  sync(): Promise<void>;
  /** sync, without the times and other facts that reading the data does not need (fdatasync). */
  datasync(): Promise<void>;
  /** New operations fail at once. Resolves, with the descriptor closed, when the reads and writes under way have ended: one that
   *  never ends (a pipe nobody writes to, a network disk that hangs) keeps close() waiting. exit() does not wait for it. */
  close(): Promise<void>;
}

class Handle implements FileHandle {
  #descriptor: FileDescriptor;
  // the operations under way, and what waits for the last of them
  #running = 0;
  #idle: PromiseWithResolvers<void> | null = null;
  constructor(descriptor: FileDescriptor) { this.#descriptor = descriptor; }
  get fd(): number { return this.#descriptor.fd(); }

  #begin(): void {
    if (this.#idle !== null) throw RtError.fromNative("file closed", "Error", "EBADF");
    this.#running++;
  }

  async #operation<T>(run: () => Promise<T>): Promise<T> {
    this.#begin();
    try {
      return await run();
    } finally {
      if (--this.#running === 0) this.#idle?.resolve();
    }
  }

  async read(buffer: Uint8Array, offset = 0, length = buffer.length - offset, position: number | null = null):
      Promise<{ bytesRead: number, buffer: Uint8Array }> {
    checkWindow(buffer, offset, length, position);
    return this.#operation(async () => {
      const bytes = await this.#descriptor.read(length, position ?? -1);
      buffer.set(bytes, offset);
      return { bytesRead: bytes.length, buffer };
    });
  }

  async write(buffer: Uint8Array, offset = 0, length = buffer.length - offset, position: number | null = null):
      Promise<{ bytesWritten: number, buffer: Uint8Array }> {
    checkWindow(buffer, offset, length, position);
    const bytesWritten = await this.#operation(() => this.#descriptor.write(buffer.subarray(offset, offset + length), position ?? -1));
    return { bytesWritten, buffer };
  }

  async sync(): Promise<void> { await this.#operation(() => this.#descriptor.sync(false)); }
  async datasync(): Promise<void> { await this.#operation(() => this.#descriptor.sync(true)); }
  async close(): Promise<void> {
    // Keep the descriptor valid until the last operation has settled.
    if (this.#running > 0) await (this.#idle ??= Promise.withResolvers<void>()).promise;
    this.#descriptor.close();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

class OpenConstants {
  get O_RDONLY(): number { return Fs.openFlag("O_RDONLY"); }
  get O_WRONLY(): number { return Fs.openFlag("O_WRONLY"); }
  get O_RDWR(): number { return Fs.openFlag("O_RDWR"); }
  get O_CREAT(): number { return Fs.openFlag("O_CREAT"); }
  get O_EXCL(): number { return Fs.openFlag("O_EXCL"); }
  get O_TRUNC(): number { return Fs.openFlag("O_TRUNC"); }
  get O_APPEND(): number { return Fs.openFlag("O_APPEND"); }
  get O_NOFOLLOW(): number { return Fs.openFlag("O_NOFOLLOW"); }
  get O_DIRECTORY(): number { return Fs.openFlag("O_DIRECTORY"); }
}

const Fs$constants = new OpenConstants();
/** Native Unix open flags. Accessing a flag on Windows throws ENOTSUP. */
export { Fs$constants as constants };

/** Unix also accepts a numeric combination of fs.constants. Unknown bits reject with EINVAL. */
export async function open(path: PathLike, flags: string | number = "r", mode = 0o666): Promise<FileHandle> {
  if (typeof flags === "number") {
    return new Handle(await Fs.openNumeric(nameOf(path), flags, modeOf({ mode }, 0o666)));
  }
  if (!["r", "r+", "w", "w+", "wx", "wx+", "a", "a+", "ax", "ax+"].includes(flags)) {
    throw new TypeError("Invalid file flag: " + flags);
  }
  const read = flags.charAt(0) === "r";
  const plus = flags.endsWith("+");
  return new Handle(await Fs.open(nameOf(path), read || plus, !read || plus, flags.charAt(0) === "a",
    flags.charAt(0) === "w", !read, flags.includes("x"), modeOf({ mode }, 0o666)));
}
