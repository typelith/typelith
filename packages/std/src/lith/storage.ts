// lith:storage — file persistence of localStorage. localStorage / sessionStorage themselves (in-memory key values) are
// runtime globals (packages/std/src/web/storage.ts); saving to a file is IO and goes through the file operations of lith-io (like lith:fs):
//   - persistLocalStorage(path): reads the file asynchronously (values already written in memory override same-named keys of the file) and installs a write-back function; then at the end of each task that changed something (one microtask)
//     the whole localStorage is written back once (several changes in a task merge into one). Writes use the atomic write of lith:fs (atomic of fs_write_bytes in crates/lith/src/rt/fs.rs): a unique temporary file <path>.tmp.<pid>.<seq> (O_EXCL) in the same directory, then rename
//     (a reader sees the old or the new file, whole). Write-back is asynchronous: an unfinished write keeps the program alive (like other IO); writes are serialized, and content newer than an unfinished write is written after it.
//   - flushLocalStorage(): writes unsaved changes now and waits.
// The file has the format of packages/std/src/web/storage.ts (one ASCII JSON object). Paths as in lith:fs (relative to the current directory, no sandbox); the directory must exist.
//
// On-demand module: only a program that imports it gets this file, so programs that do not use it keep their function numbers and IR; therefore module-level state is fine here.
// The Node counterpart is packages/host-node/src/lith/storage.mjs (same file and order, on Node's own localStorage).
//
//   import { persistLocalStorage } from "lith:storage";
//   await persistLocalStorage("settings.json");

import { Error } from "../values/errors.js";
import { Promise as __Promise, __rejectPromise, __resolvePromise } from "../async/promise.js";
import { link, readFile, writeFile } from "./fs.js";
import { resolve } from "./path.js";
import { __storageAttach, __storageFlush, __storageParse, localStorage as __local, StorageData } from "../web/storage.js";

class Persisted {
  // Absolute path: fixed at the call, so a later chdir cannot redirect to a file of the same name in another directory
  path: string;
  attached = false;
  // A write-back is in flight; content that arrives before it finishes (only the latest is kept)
  writing = false;
  next: string | null = null;
  // Content whose write failed and is not on disk (flushLocalStorage writes it again), and that error
  failed: string | null = null;
  error: unknown = undefined;
  // The last content sent (equal content is not written again: the microtask still queued after flushLocalStorage submits it once more)
  last: string | null = null;
  // What flushLocalStorage waits for
  waiters: __Promise<unknown>[] = [];

  constructor(path: string) {
    this.path = resolve(path);
  }
}

let persisted: Persisted | null = null;

/**
 * Persists localStorage to path: reads the file (starts empty without one; values already written in memory override same-named keys of the file), then writes back at the end of each task that changed something
 * (a unique temporary file in the same directory, then rename). A relative path is resolved against the current directory at the call. A read error other than ENOENT rejects and nothing is installed. A corrupt file (not a JSON object, or a value that is not a string) is hard-linked exclusively to <path>.bad, one line goes to stderr, and it starts empty
 * (an existing <path>.bad is kept and this file is overwritten by the next write-back; a failed backup rejects). If it exceeds the quota together with memory, it rejects (QuotaExceededError), memory and file stay unchanged and you may call again. A failed write-back also prints one line to stderr. A program can persist only one file (a second call rejects).
 */
export async function persistLocalStorage(path: string): Promise<void> {
  if (persisted !== null) throw new Error("lith:storage: localStorage is already persisted to " + persisted.path);
  const p = new Persisted(path);
  persisted = p;
  try {
    let text = "";
    try {
      text = await readFile(p.path, "utf8");
    } catch (e) {
      if (!(e instanceof Error) || (e as { code?: string }).code !== "ENOENT") throw e;
    }
    let read = __storageParse(text);
    if (read === null) {
      await setAside(p.path);
      read = new StorageData();
    }
    __storageAttach(read, (data: string): void => save(p, data));
  } catch (e) {
    persisted = null;
    throw e;
  }
  p.attached = true;
}

// Only backs up; the original name is replaced at the atomic write-back. After linking, the original name may already point to a new file written by another process.
async function setAside(path: string): Promise<void> {
  const bad = path + ".bad";
  let taken = false;
  try {
    await link(path, bad);
  } catch (e) {
    if ((e as { code?: string }).code !== "EEXIST") throw e;
    taken = true;
  }
  console.error("lith: localStorage: " + path + " is not a storage file; starting empty; "
    + (taken ? "the next save replaces it, because " + bad + " already exists" : "it is kept as " + bad));
}

/** Writes unsaved changes now; waits for this and earlier write-backs. Rejects if writing fails. Without persistLocalStorage it does nothing. */
export function flushLocalStorage(): Promise<void> {
  const p = persisted;
  const done = new __Promise<void>();
  if (p !== null && p.attached && __local.__data().queued) __storageFlush();
  if (p !== null && !p.writing && p.failed !== null) write(p, p.failed);
  if (p === null || !p.writing) __resolvePromise(done, undefined);
  else p.waiters.push(done);
  return done;
}

function save(p: Persisted, data: string): void {
  if (p.writing) {
    p.next = data === p.last ? null : data;
    return;
  }
  if (data === p.last) return;
  write(p, data);
}

function write(p: Persisted, data: string): void {
  p.writing = true;
  p.last = data;
  p.failed = null;
  writeFile(p.path, data, { atomic: true }).then(
    (): void => written(p),
    (e: unknown): void => {
      console.error("lith: localStorage: cannot write " + p.path + ": " + (e instanceof Error ? (e as Error).message : String(e)));
      p.last = null;
      p.failed = data;
      p.error = e;
      written(p);
    },
  );
}

function written(p: Persisted): void {
  p.writing = false;
  const next = p.next;
  if (next !== null) {
    p.next = null;
    write(p, next);
    return;
  }
  const ws = p.waiters;
  p.waiters = [];
  for (let i = 0; i < ws.length; i++) {
    if (p.failed === null) __resolvePromise(ws[i]!, undefined);
    else __rejectPromise(ws[i]!, p.error);
  }
}
