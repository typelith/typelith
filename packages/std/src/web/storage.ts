// Web Storage: localStorage / sessionStorage.
// - The synchronous interface of the Web: length, key(i), getItem, setItem, removeItem, clear. Key order as in Node (sorted by UTF-16LE bytes; the Web leaves order to the implementation).
// - Quota: the total length (UTF-16 code units) of all keys and values of one Storage is at most 5 MiB (5 242 880, as Node / browsers); beyond it QuotaExceededError.
// - Both live in memory. File persistence of localStorage is persistLocalStorage(path) of lith:storage (packages/std/src/lith/storage.ts, via lith-io):
//   it reads the file and installs a write-back function; later changes are written back once when the current task ends (one microtask; temporary file, then rename).
//   Without it (a program that never calls it) the data lives only until the process ends, like sessionStorage.
// - No property-style access (localStorage.foo) and no storage event (there is only one window).

import { internalFields } from "lith:internal:core";
import { DOMException } from "../values/errors.js";
import { __queueMicrotask } from "../async/promise.js";
import { __rt_toString } from "../values/core.js";
import { __StrBuf } from "../values/util.js";
import { JSON$parse } from "../serialization/json.js";
import { __isPrimitive } from "../values/core.js";
import { __objKeys, __objValue } from "../values/object.js";

const QUOTA = 5242880;

/** a < b by UTF-16LE byte order (Node's localStorage stores UTF-16LE BLOBs and sorts by them): for each code unit compare the low byte first, then the high byte. */
function keyLess(a: string, b: string): boolean {
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    const xl = x & 255;
    const yl = y & 255;
    if (xl !== yl) return xl < yl;
    return x < y;
  }
  return a.length < b.length;
}

// Content of one Storage (created on first use: the two globals are in every program's module initialization and must be small). save / queued are only for localStorage persistence.
export class StorageData {
  keys: string[] = [];
  values: string[] = [];
  used = 0;
  save: ((data: string) => void) | null = null;
  queued = false;

  // Position of the key; -(insertion point) - 1 if absent
  find(key: string): number {
    const keys = this.keys;
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const k = keys[mid]!;
      if (k === key) return mid;
      if (keyLess(k, key)) lo = mid + 1;
      else hi = mid;
    }
    return -lo - 1;
  }
  // Puts one key value; the caller checks the quota first
  put(key: string, value: string): void {
    const i = this.find(key);
    if (i >= 0) {
      this.used += value.length - this.values[i]!.length;
      this.values[i] = value;
      return;
    }
    this.used += key.length + value.length;
    this.keys.splice(-i - 1, 0, key);
    this.values.splice(-i - 1, 0, value);
  }
}

function quotaExceeded(): DOMException {
  return new DOMException("Setting the value exceeded the quota", "QuotaExceededError");
}

@internalFields
export class Storage {
  __d: StorageData | null = null;
  __local: boolean;

  constructor(local: boolean) {
    this.__local = local;
  }

  __data(): StorageData {
    let d = this.__d;
    if (d === null) {
      d = new StorageData();
      this.__d = d;
    }
    return d;
  }

  get length(): number {
    return this.__data().keys.length;
  }
  key(index: unknown): string | null {
    const keys = this.__data().keys;
    const i = (typeof index === "number" ? (index as number) : 0) >>> 0; // WebIDL unsigned long
    return i < keys.length ? keys[i]! : null;
  }
  getItem(key: unknown): string | null {
    const d = this.__data();
    const i = d.find(__rt_toString(key));
    return i >= 0 ? d.values[i]! : null;
  }
  setItem(key: unknown, value: unknown): void {
    const d = this.__data();
    const k = __rt_toString(key);
    const v = __rt_toString(value);
    const i = d.find(k);
    const old = i >= 0 ? k.length + d.values[i]!.length : 0;
    if (d.used - old + k.length + v.length > QUOTA) throw quotaExceeded();
    if (i >= 0 && d.values[i] === v) return;
    d.put(k, v);
    if (this.__local) storageChanged(d);
  }
  removeItem(key: unknown): void {
    const d = this.__data();
    const k = __rt_toString(key);
    const i = d.find(k);
    if (i < 0) return;
    d.used -= k.length + d.values[i]!.length;
    d.keys.splice(i, 1);
    d.values.splice(i, 1);
    if (this.__local) storageChanged(d);
  }
  clear(): void {
    const d = this.__data();
    if (d.keys.length === 0) return;
    d.keys = [];
    d.values = [];
    d.used = 0;
    if (this.__local) storageChanged(d);
  }
}

export const localStorage: Storage = new Storage(true);
export const sessionStorage: Storage = new Storage(false);

// ---- Persistence (only after a write-back function is installed; lith:storage, packages/std/src/lith/storage.ts) ---------------------------------------------------------

function storageChanged(d: StorageData): void {
  if (d.save === null || d.queued) return;
  d.queued = true;
  __queueMicrotask(__storageFlush);
}

/** File format: one JSON object (keys in Storage order), non-ASCII and control characters written as \uXXXX (the file is ASCII only; lone surrogates survive). */
function putQuoted(out: __StrBuf, s: string): void {
  out.put(0x22);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out.puts("\\\"");
    else if (c === 0x5c) out.puts("\\\\");
    else if (c < 0x20 || c >= 0x7f) {
      out.puts("\\u");
      out.putHex(c, 4, false);
    } else out.put(c);
  }
  out.put(0x22);
}

export function __storageSerialize(): string {
  const d = localStorage.__data();
  const out = new __StrBuf(256);
  out.put(0x7b);
  for (let i = 0; i < d.keys.length; i++) {
    if (i > 0) out.puts(",\n");
    putQuoted(out, d.keys[i]!);
    out.put(0x3a);
    putQuoted(out, d.values[i]!);
  }
  out.puts("}\n");
  return out.done();
}

/** Writes back now (later changes queue another write). Does nothing without a write-back function. */
export function __storageFlush(): void {
  const d = localStorage.__data();
  d.queued = false;
  const save = d.save;
  if (save !== null) save(__storageSerialize());
}

/** Key values in the file ("" = no file); null for a corrupt file (not a JSON object, or a value that is not a string): none of it is used. */
export function __storageParse(text: string): StorageData | null {
  const d = new StorageData();
  if (text === "") return d;
  let parsed: unknown = null;
  try {
    parsed = JSON$parse(text);
  } catch (e) {
    return null;
  }
  if (__isPrimitive(parsed) || Array.isArray(parsed)) return null;
  const ks = __objKeys(parsed);
  for (let i = 0; i < ks.length; i++) {
    const v = __objValue(parsed, ks, i);
    if (typeof v !== "string") return null;
    d.put(ks[i]!, v as string);
  }
  return d;
}

/**
 * Installs localStorage persistence: d is what __storageParse read; values written in memory earlier override its same-named keys; save is then called once at the end of each task that changed something.
 * If the merged data exceeds the quota, throws QuotaExceededError: nothing changes and nothing is installed.
 */
export function __storageAttach(d: StorageData, save: (data: string) => void): void {
  const memory = localStorage.__data();
  for (let i = 0; i < memory.keys.length; i++) d.put(memory.keys[i]!, memory.values[i]!);
  if (d.used > QUOTA) throw quotaExceeded();
  d.save = save;
  localStorage.__d = d;
  if (memory.keys.length > 0) storageChanged(d);
}

export {
  localStorage as __lib_localStorage,
  sessionStorage as __lib_sessionStorage,
  Storage as __lib_Storage,
};
