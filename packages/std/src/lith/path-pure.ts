/** The path segment separator: "/". */
export const sep = "/";
/** The PATH-list delimiter: ":". */
export const delimiter = ":";

/** The parts of a path, as `parse` returns and `format` takes them. */
export interface ParsedPath {
  /** The root: "/" for an absolute path, "" otherwise. */
  root: string;
  /** The directory part (`dirname(path)` without the trailing-slash rules: "" when there is none). */
  dir: string;
  /** The last segment, with its extension (`basename(path)`). */
  base: string;
  /** The extension of `base`, including the dot ("" when none). */
  ext: string;
  /** `base` without `ext`. */
  name: string;
}

export const SLASH = 47;
const DOT = 46;

// Resolve '.' and '..' in `path` (no leading/trailing handling); `allowAboveRoot` keeps leading '..' (relative paths).
export function normalizeString(path: string, allowAboveRoot: boolean): string {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i <= path.length; ++i) {
    if (i < path.length && path.charCodeAt(i) !== SLASH) continue;
    const part = path.slice(start, i);
    start = i + 1;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (allowAboveRoot) parts.push(part);
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

/** Normalize `path`: collapse repeated slashes, resolve '.' and '..', keep a trailing slash; "" gives ".". */
export function normalize(path: string): string {
  if (path.length === 0) return ".";
  const isAbsolute = path.charCodeAt(0) === SLASH;
  const trailingSeparator = path.charCodeAt(path.length - 1) === SLASH;
  path = normalizeString(path, !isAbsolute);
  if (path.length === 0) {
    if (isAbsolute) return "/";
    return trailingSeparator ? "./" : ".";
  }
  if (trailingSeparator) path += "/";
  return isAbsolute ? "/" + path : path;
}

/** Is `path` absolute (starts with "/")? */
export function isAbsolute(path: string): boolean {
  return path.length > 0 && path.charCodeAt(0) === SLASH;
}

/** Join the non-empty `paths` with "/" and normalize the result; no non-empty argument gives ".". */
export function join(...paths: string[]): string {
  let joined = "";
  for (const path of paths) {
    if (path === "") continue;
    joined = joined === "" ? path : joined + "/" + path;
  }
  return normalize(joined);
}

/** The directory part of `path` ("." when there is none, "/" for the root). */
export function dirname(path: string): string {
  const end = componentEnd(path, 0, false);
  const start = componentStart(path, end, 0, false);
  const hasRoot = path.charCodeAt(0) === SLASH;
  if (start <= 1) return hasRoot ? "/" : ".";
  if (hasRoot && start === 2) return "//";
  return path.slice(0, start - 1);
}

/** The last segment of `path` (trailing slashes ignored), with `suffix` removed when it ends the name (and is not the whole name). */
export function basename(path: string, suffix?: string, windows = false): string {
  const end = componentEnd(path, 0, windows);
  const start = componentStart(path, end, 0, windows);
  if (suffix !== undefined && suffix.length > 0 && suffix.length <= path.length) {
    if (suffix === path) return "";
    const cut = end - suffix.length;
    for (let i = end - 1; i >= start && i >= cut; --i) {
      if (path.charCodeAt(i) !== suffix.charCodeAt(i - cut)) return path.slice(start, end);
    }
    // Node keeps trailing slashes when the component runs out before the suffix.
    if (cut < start) return path.slice(start);
    if (cut > start) return path.slice(start, cut);
  }
  return path.slice(start, end);
}

/** The extension of the last segment of `path`, with its dot; "" for none, for dotfiles (".bashrc") and for ".." ("foo." gives "."). */
export function extname(path: string): string {
  const end = componentEnd(path, 0, false);
  const start = componentStart(path, end, 0, false);
  if (end - start === 2 && path.charCodeAt(start) === DOT && path.charCodeAt(start + 1) === DOT) return "";
  for (let i = end - 1; i > start; --i) {
    if (path.charCodeAt(i) === DOT) return path.slice(i, end);
  }
  return "";
}

/** Build a path from the parts of a ParsedPath: `dir` (or `root`) + "/" + `base` (or `name` + `ext`). */
export function format(pathObject: Partial<ParsedPath>): string {
  return formatPath(pathObject, sep);
}

function formatPath(pathObject: Partial<ParsedPath>, separator: string): string {
  const dir = pathObject.dir !== undefined && pathObject.dir !== "" ? pathObject.dir : pathObject.root;
  const ext = pathObject.ext ?? "";
  const base = pathObject.base !== undefined && pathObject.base !== "" ? pathObject.base : (pathObject.name ?? "") + (ext === "" || ext.startsWith(".") ? ext : "." + ext);
  const d = dir ?? "";
  if (d === "") return base;
  return d === pathObject.root ? d + base : d + separator + base;
}

function componentEnd(path: string, limit: number, win: boolean): number {
  let end = path.length;
  while (end > limit && isSep(path.charCodeAt(end - 1), win)) end--;
  return end;
}

function componentStart(path: string, end: number, limit: number, win: boolean): number {
  let start = end;
  while (start > limit && !isSep(path.charCodeAt(start - 1), win)) start--;
  return start;
}

// Shared core of posix.parse and win32.parse: `limit` is the end of the root; `win` also treats "\\" as a separator.
function parseAfterRoot(path: string, limit: number, win: boolean): ParsedPath {
  const root = path.slice(0, limit);
  const end = componentEnd(path, limit, win);
  const start = componentStart(path, end, limit, win);
  const base = path.slice(start, end);
  let ext = extname(base);
  // Node quirk kept byte-for-byte: posix "/.." (base right after the root) has ext "." and name ".".
  if (!win && limit === 1 && start === 1 && base === "..") ext = ".";
  const dir = start > limit ? path.slice(0, start - 1) : root;
  return { root, dir, base, ext, name: base.slice(0, base.length - ext.length) };
}

function isSep(code: number, win: boolean): boolean { return code === SLASH || (win && code === 92); }

/** Split `path` into root, dir, base, ext and name. */
export function parse(path: string): ParsedPath {
  return parseAfterRoot(path, path.charCodeAt(0) === SLASH ? 1 : 0, false);
}

/** POSIX methods remain usable when destructured, like the named exports. */
export class posix {
  static readonly sep = "/";
  static readonly delimiter = ":";
  static join(...paths: string[]): string { return join(...paths); }
  static normalize(path: string): string { return normalize(path); }
  static isAbsolute(path: string): boolean { return isAbsolute(path); }
  static dirname(path: string): string { return dirname(path); }
  static basename(path: string, suffix?: string): string { return basename(path, suffix); }
  static extname(path: string): string { return extname(path); }
  static parse(path: string): ParsedPath { return parse(path); }
  static format(parts: Partial<ParsedPath>): string { return format(parts); }
}

function isSeparator(c: string): boolean { return c === "\\" || c === "/"; }
function drive(path: string): boolean {
  const code = path.charCodeAt(0) | 32;
  return code >= 97 && code <= 122 && path.charAt(1) === ":";
}

interface WindowsRoot {
  device: string;
  absolute: boolean;
  end: number;
}

// Keep the original root extent for dirname/parse, even when its spelling
// differs from the canonical device used by normalize/resolve.
export function windowsRoot(path: string, resolving = false): WindowsRoot {
  if (drive(path)) {
    const absolute = isSeparator(path.charAt(2));
    return { device: path.slice(0, 2), absolute, end: absolute ? 3 : 2 };
  }
  if (!isSeparator(path.charAt(0))) return { device: "", absolute: false, end: 0 };
  if (isSeparator(path.charAt(1))) {
    let i = 2;
    while (i < path.length && !isSeparator(path.charAt(i))) i++;
    const server = path.slice(2, i);
    while (isSeparator(path.charAt(i))) i++;
    if (resolving && (server === "?" || server === ".")) {
      return { device: "\\\\" + server, absolute: true, end: i };
    }
    const start = i;
    while (i < path.length && !isSeparator(path.charAt(i))) i++;
    if (server !== "" && start < i) {
      return { device: "\\\\" + server + "\\" + path.slice(start, i), absolute: true, end: i < path.length ? i + 1 : i };
    }
  }
  return { device: "", absolute: true, end: 1 };
}

function slashes(path: string): string { return path.replaceAll("\\", "/"); }

export function windowsTail(path: string, absolute: boolean): string {
  return normalizeString(slashes(path), !absolute).replaceAll("/", "\\");
}

export class win32 {
  static readonly sep = "\\";
  static readonly delimiter = ";";

  static isAbsolute(path: string): boolean {
    return isSeparator(path.charAt(0)) || (drive(path) && isSeparator(path.charAt(2)));
  }

  static normalize(path: string): string {
    const root = windowsRoot(path, true);
    let tail = windowsTail(path.slice(root.end), root.absolute);
    if (tail === "" && !root.absolute) tail = ".";
    if (tail !== "" && isSeparator(path.charAt(path.length - 1))) tail += "\\";
    // Normalization must never turn an ordinary relative name into a device.
    if (!root.absolute && root.device === "" && (drive(tail) || path.endsWith(":") || path.includes(":\\") || path.includes(":/"))) {
      tail = ".\\" + tail;
    }
    return root.device + (root.absolute ? "\\" : "") + tail;
  }

  static join(...paths: string[]): string {
    let joined = "";
    let unc = false;
    for (const path of paths) {
      if (path === "") continue;
      if (joined === "") {
        unc = path.length > 2 && isSeparator(path.charAt(0)) && isSeparator(path.charAt(1)) && !isSeparator(path.charAt(2));
        joined = path;
      } else joined += "\\" + path;
    }
    // Only an explicit first UNC component may introduce a network root.
    if (!unc && isSeparator(joined.charAt(0))) {
      let i = 1;
      while (isSeparator(joined.charAt(i))) i++;
      joined = "\\" + joined.slice(i);
    }
    return win32.normalize(joined);
  }

  static basename(path: string, suffix?: string): string {
    if (suffix === path) return "";
    return basename(drive(path) ? path.slice(2) : path, suffix, true);
  }

  static dirname(path: string): string {
    return win32.parse(path).dir || ".";
  }

  static extname(path: string): string {
    return extname(win32.basename(path));
  }

  static parse(path: string): ParsedPath { return parseAfterRoot(path, windowsRoot(path).end, true); }

  static format(parts: Partial<ParsedPath>): string { return formatPath(parts, "\\"); }
}
