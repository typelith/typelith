// The default exports and posix operate on slash-separated paths. win32 is
// host-independent, including drive-relative paths and UNC shares.
import { Path, Process } from "lith:internal:system";

import { SLASH, normalizeString, windowsRoot, windowsTail, win32 as windows, type ParsedPath,
  join, normalize, isAbsolute, dirname, basename, extname, parse, format } from "./path-pure.js";

// The current directory used by resolve / relative (lith:process.cwd()).
function cwd(): string {
  return Process.currentDirectory();
}

/** Resolve `paths` right to left into an absolute, normalized path (a relative result is joined onto the current directory). */
export function resolve(...paths: string[]): string {
  let resolvedPath = "";
  let resolvedAbsolute = false;
  for (let i = paths.length - 1; i >= -1 && !resolvedAbsolute; i--) {
    const path = i >= 0 ? paths[i]! : cwd();
    if (path.length === 0) continue;
    resolvedPath = path + "/" + resolvedPath;
    resolvedAbsolute = path.charCodeAt(0) === SLASH;
  }
  resolvedPath = normalizeString(resolvedPath, !resolvedAbsolute);
  if (resolvedAbsolute) return "/" + resolvedPath;
  return resolvedPath.length > 0 ? resolvedPath : ".";
}

/** The path from `from` to `to` (both resolved first); "" when they are the same. */
export function relative(from: string, to: string): string {
  if (from === to) return "";
  from = resolve(from);
  to = resolve(to);
  if (from === to) return "";
  const fromStart = 1;
  const fromEnd = from.length;
  const fromLen = fromEnd - fromStart;
  const toStart = 1;
  const toLen = to.length - toStart;
  const length = fromLen < toLen ? fromLen : toLen;
  let lastCommonSep = -1;
  let i = 0;
  for (; i < length; i++) {
    const fromCode = from.charCodeAt(fromStart + i);
    if (fromCode !== to.charCodeAt(toStart + i)) break;
    else if (fromCode === SLASH) lastCommonSep = i;
  }
  if (i === length) {
    if (toLen > length) {
      if (to.charCodeAt(toStart + i) === SLASH) return to.slice(toStart + i + 1);
      if (i === 0) return to.slice(toStart + i);
    } else if (fromLen > length) {
      if (from.charCodeAt(fromStart + i) === SLASH) lastCommonSep = i;
      else if (i === 0) lastCommonSep = 0;
    }
  }
  let out = "";
  for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
    if (i === fromEnd || from.charCodeAt(i) === SLASH) out += out.length === 0 ? ".." : "/..";
  }
  return out + to.slice(toStart + lastCommonSep);
}

/** POSIX methods remain usable when destructured, like the named exports. */
export class posix {
  static readonly sep = "/";
  static readonly delimiter = ":";
  static join(...paths: string[]): string { return join(...paths); }
  static resolve(...paths: string[]): string { return resolve(...paths); }
  static relative(from: string, to: string): string { return relative(from, to); }
  static normalize(path: string): string { return normalize(path); }
  static isAbsolute(path: string): boolean { return isAbsolute(path); }
  static dirname(path: string): string { return dirname(path); }
  static basename(path: string, suffix?: string): string { return basename(path, suffix); }
  static extname(path: string): string { return extname(path); }
  static parse(path: string): ParsedPath { return parse(path); }
  static format(parts: Partial<ParsedPath>): string { return format(parts); }
}

// Where a relative path on `device` starts ("": the current drive): Windows keeps a directory per drive, the current one in the process and
// the others in variables such as "=D:"; without one it is the root of the drive.
function driveDirectory(device: string): string {
  const current = cwd();
  const same = (path: string): boolean => windowsRoot(path, true).device.toLowerCase() === device.toLowerCase();
  if (device === "" || windowsRoot(current, true).device === "" || same(current)) return current;
  const name = "=" + device.toUpperCase() + "=";
  for (const entry of Process.environment()) {
    if (entry.slice(0, name.length).toUpperCase() === name && same(entry.slice(name.length))) return entry.slice(name.length);
  }
  return device + "\\";
}

export class win32 {
  static readonly sep = "\\";
  static readonly delimiter = ";";

  static isAbsolute(path: string): boolean { return windows.isAbsolute(path); }
  static normalize(path: string): string { return windows.normalize(path); }
  static join(...paths: string[]): string { return windows.join(...paths); }
  static basename(path: string, suffix?: string): string { return windows.basename(path, suffix); }
  static dirname(path: string): string { return windows.dirname(path); }
  static extname(path: string): string { return windows.extname(path); }
  static parse(path: string): ParsedPath { return windows.parse(path); }
  static format(parts: Partial<ParsedPath>): string { return windows.format(parts); }

  static resolve(...paths: string[]): string {
    let device = "";
    let absolute = false;
    let tail = "";
    for (let i = paths.length - 1; i >= -1; i--) {
      const path = i >= 0 ? paths[i]! : driveDirectory(device);
      if (path === "") continue;
      const root = windowsRoot(path, true);
      if (root.device !== "") {
        if (device !== "" && device.toLowerCase() !== root.device.toLowerCase()) continue;
        if (device === "") device = root.device;
      }
      if (!absolute) {
        tail = path.slice(root.end) + "\\" + tail;
        absolute = root.absolute;
      }
      if (absolute && device !== "") break;
    }
    return device + (absolute ? "\\" : "") + windowsTail(tail, absolute);
  }

  static relative(from: string, to: string): string {
    if (from === to) return "";
    const source = win32.resolve(from);
    const target = win32.resolve(to);
    let a = 0;
    let b = 0;
    while (source.charAt(a) === "\\") a++;
    while (target.charAt(b) === "\\") b++;
    let aEnd = source.length;
    let bEnd = target.length;
    while (aEnd > a && source.charAt(aEnd - 1) === "\\") aEnd--;
    while (bEnd > b && target.charAt(bEnd - 1) === "\\") bEnd--;
    const left = source.slice(a, aEnd).toLowerCase();
    const right = target.slice(b, bEnd).toLowerCase();
    if (left === right) return "";
    if (left === "") return target.slice(b, bEnd);
    const limit = Math.min(left.length, right.length);
    let common = -1;
    let i = 0;
    while (i < limit && left.charAt(i) === right.charAt(i)) {
      if (left.charAt(i) === "\\") common = i;
      i++;
    }
    if (i < limit && common === -1) return target;
    if (i === limit && right.length > limit) {
      if (right.charAt(i) === "\\") return target.slice(b + i + 1);
      if (i === 2) return target.slice(b + i);
    } else if (i === limit && left.length > limit) {
      if (left.charAt(i) === "\\") common = i;
      else if (i === 2) common = 3;
    }
    let out = "";
    for (i = common + 1; i <= left.length; i++) {
      if (i === left.length || left.charAt(i) === "\\") out += out === "" ? ".." : "\\..";
    }
    if (out === "" && right.charAt(common) === "\\") common++;
    return out + target.slice(b + Math.max(0, common), bEnd);
  }
}

export interface FileUrlOptions {
  windows?: boolean;
}

export function fileURLToPath(input: URL | string, options?: FileUrlOptions): string {
  const url = typeof input === "string" ? new URL(input) : input;
  if (url.protocol !== "file:") throw new TypeError("The URL must be of scheme file");
  return Path.fileUrlToPath(url.hostname, url.pathname, options?.windows === true);
}

export function pathToFileURL(path: string, options?: FileUrlOptions): URL {
  const windows = options?.windows === true;
  // A backslash UNC path must retain the host/share boundary. Resolving
  // "\\host" as a root-relative local path would silently drop the authority.
  if (windows && path.startsWith("\\\\") && !path.startsWith("\\\\?\\")) {
    return new URL(Path.pathToFileUrl(path, true));
  }
  let full = windows ? win32.resolve(path) : resolve(path);
  if (windows && full.startsWith("\\\\?\\UNC\\")) full = "\\\\" + full.slice(8);
  else if (windows && full.startsWith("\\\\?\\")) full = full.slice(4);
  const separator = windows ? "\\" : "/";
  if (path.endsWith("/") || (windows && path.endsWith("\\"))) {
    if (!full.endsWith(separator)) full += separator;
  }
  return new URL(Path.pathToFileUrl(full, windows));
}
