// lith:storage on Node (counterpart of packages/std/src/lith/storage.ts): localStorage itself is Node's own (needs --localstorage-file; traces and tests give a
// new storage file each time, so it starts empty as on native). Only file persistence is done here, with the same rules as native:
//   - persistLocalStorage(path): the path becomes absolute at the call; the file is read asynchronously (ENOENT starts empty, other errors reject); values written in memory earlier override same-named keys of the file; a corrupt file is hard-linked exclusively to <path>.bad and keeps its name until the atomic write-back replaces it,
//     the same line goes to stderr and it starts empty.
//   - Changes (setItem that really changes a value, removeItem that removes something, clear that clears something) are written back once at the end of the current task (one microtask): the format of packages/std/src/web/storage.ts
//     (keys in Node's key(i) order, non-ASCII as \uXXXX).
//     Each save renames its own exclusive temporary file in the same directory.
// Node's Storage has no change callback, so three methods of Storage.prototype are wrapped (only localStorage is watched).
import * as fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

let persisted = null;

function storage() {
  const s = globalThis.localStorage;
  if (s === undefined) throw new Error('lith:storage on Node needs --localstorage-file (Node has no localStorage without it)');
  return s;
}

const HEX = '0123456789abcdef';
function quote(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c < 0x20 || c >= 0x7f) out += '\\u' + HEX[(c >> 12) & 15] + HEX[(c >> 8) & 15] + HEX[(c >> 4) & 15] + HEX[c & 15];
    else out += String.fromCharCode(c);
  }
  return out + '"';
}

function serialize(s) {
  let out = '{';
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (i > 0) out += ',\n';
    out += quote(k) + ':' + quote(s.getItem(k));
  }
  return out + '}\n';
}

let wrapped = false;
function wrapStorage() {
  if (wrapped) return;
  wrapped = true;
  const P = Object.getPrototypeOf(storage());
  const { setItem, removeItem, clear } = P;
  P.setItem = function (k, v) {
    if (this !== globalThis.localStorage || persisted === null) return setItem.call(this, k, v);
    const before = this.getItem(String(k));
    setItem.call(this, k, v);
    if (before !== String(v)) changed();
  };
  P.removeItem = function (k) {
    if (this !== globalThis.localStorage || persisted === null) return removeItem.call(this, k);
    const had = this.getItem(String(k)) !== null;
    removeItem.call(this, k);
    if (had) changed();
  };
  P.clear = function () {
    if (this !== globalThis.localStorage || persisted === null) return clear.call(this);
    const had = this.length > 0;
    clear.call(this);
    if (had) changed();
  };
}

function changed() {
  const p = persisted;
  if (p === null || !p.attached || p.queued) return;
  p.queued = true;
  queueMicrotask(flushNow);
}

function flushNow() {
  const p = persisted;
  if (p === null) return;
  p.queued = false;
  save(p, serialize(storage()));
}

function save(p, data) {
  if (p.writing) {
    p.next = data === p.last ? null : data;
    return;
  }
  if (data === p.last) return;
  write(p, data);
}

async function replace(p, data) {
  const tmp = join(dirname(p.path), randomUUID() + '.tmp');
  const file = await fsp.open(tmp, 'wx');
  try {
    try {
      await file.writeFile(data, 'utf8');
    } finally {
      await file.close();
    }
    await fsp.rename(tmp, p.path);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}

async function write(p, data) {
  p.writing = true;
  p.last = data;
  p.failed = null;
  try {
    await replace(p, data);
  } catch (e) {
    console.error('lith: localStorage: cannot write ' + p.path + ': ' + e.message);
    p.last = null;
    p.failed = data;
    p.error = e;
  } finally {
    written(p);
  }
}

function written(p) {
  p.writing = false;
  if (p.next !== null) {
    const next = p.next;
    p.next = null;
    write(p, next);
    return;
  }
  const ws = p.waiters;
  p.waiters = [];
  for (const w of ws) {
    if (p.failed === null) w.resolve();
    else w.reject(p.error);
  }
}

const QUOTA = 5242880;

// Key values in the file; null for a corrupt file: none of it is used
function parseStorage(text) {
  if (text === '') return new Map();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.entries(parsed);
  return entries.every(([, v]) => typeof v === 'string') ? new Map(entries) : null;
}

// As __storageAttach of packages/std/src/web/storage.ts: memory overrides same-named keys of the file, nothing changes beyond quota; if memory has content, a write-back is queued
function attach(p, read) {
  const s = storage();
  const had = s.length;
  const merged = new Map(read);
  for (let i = 0; i < had; i++) merged.set(s.key(i), s.getItem(s.key(i)));
  let used = 0;
  for (const [k, v] of merged) used += k.length + v.length;
  if (used > QUOTA) throw new DOMException('Setting the value exceeded the quota', 'QuotaExceededError');
  s.clear();
  for (const [k, v] of merged) s.setItem(k, v);
  p.attached = true;
  if (had > 0) changed();
}

// As setAside of packages/std/src/lith/storage.ts
async function setAside(path) {
  const bad = path + '.bad';
  let taken = false;
  try {
    await fsp.link(path, bad);
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    taken = true;
  }
  console.error('lith: localStorage: ' + path + ' is not a storage file; starting empty; '
    + (taken ? 'the next save replaces it, because ' + bad + ' already exists' : 'it is kept as ' + bad));
}

export async function persistLocalStorage(path) {
  if (persisted !== null) throw new Error('lith:storage: localStorage is already persisted to ' + persisted.path);
  storage();
  wrapStorage();
  const p = { path: resolve(path), attached: false, queued: false, writing: false, next: null, last: null, failed: null, error: undefined, waiters: [] };
  persisted = p;
  try {
    const text = await fsp.readFile(p.path, 'utf8').catch((e) => {
      if (e?.code !== 'ENOENT') throw e;
      return '';
    });
    let read = parseStorage(text);
    if (read === null) {
      await setAside(p.path);
      read = new Map();
    }
    attach(p, read);
  } catch (e) {
    persisted = null;
    throw e;
  }
}

export function flushLocalStorage() {
  const p = persisted;
  if (p !== null && p.attached && p.queued) flushNow();
  if (p !== null && !p.writing && p.failed !== null) write(p, p.failed);
  if (p === null || !p.writing) return Promise.resolve();
  return new Promise((resolve, reject) => p.waiters.push({ resolve, reject }));
}
