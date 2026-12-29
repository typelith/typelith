// A glob walks one directory at a time. Both drivers use the same active
// pattern suffixes, so '**' can skip a level or consume the next directory
// without rescanning a tree for each matching pattern.
import { decodeDirents } from "./dirents.js";
import { Fs, type DirentBatch } from "lith:internal:system";
import { Dirent, statSync } from "../lith/fs.js";
import { __pathOf } from "../url/file-url.js";
import { basename, dirname, join, resolve } from "../lith/path.js";

export interface GlobOptions {
  cwd?: string | URL;
  /** Patterns (matched like the results, relative to `cwd`) or a predicate given the entry's name or relative path. */
  exclude?: string[] | ((path: string) => boolean);
  withFileTypes?: boolean;
}

/** `withFileTypes: true`: the `exclude` predicate is given the entry's `Dirent`. */
export interface GlobDirentOptions {
  cwd?: string | URL;
  exclude?: string[] | ((entry: Dirent) => boolean);
  withFileTypes: true;
}

type Patterns = string | string[];
type Match = string | Dirent;

// POSIX bracket classes accepted inside [...] (minimatch's set), as regexp class bodies.
function posixClass(name: string): string | undefined {
  switch (name) {
    case "alnum": return "0-9A-Za-z";
    case "alpha": return "A-Za-z";
    case "ascii": return "\\x00-\\x7f";
    case "blank": return " \\t";
    case "cntrl": return "\\x00-\\x1f\\x7f";
    case "digit": return "0-9";
    case "graph": return "!-~";
    case "lower": return "a-z";
    case "print": return " -~";
    case "punct": return "!-\\/:-@\\[-`{-~";
    case "space": return " \\t\\n\\r\\f\\v";
    case "upper": return "A-Z";
    case "word": return "0-9A-Za-z_";
    case "xdigit": return "0-9A-Fa-f";
    default: return undefined;
  }
}

function escapeLiteral(c: string): string {
  return "^$\\.*+?()[]{}|/".includes(c) ? "\\" + c : c;
}

function escapeInClass(c: string): string {
  return "\\]^[-".includes(c) ? "\\" + c : c;
}

interface ClassAtom {
  end: number;
  source: string;
  literal: string | undefined;
}

// Parse a bracket expression starting at text[start] === "[". '!' or '^' negates, a ']' first in the set is a
// literal member, "a-c" is a range (a reversed range contributes nothing), "[:alpha:]" is a POSIX class. A '/'
// can never be inside: components are split first. Backslash is not an escape: the pattern was normalized to '/'.
// No closing ']' means the '[' is an ordinary character (undefined).
function parseClass(text: string, start: number): ClassAtom | undefined {
  let i = start + 1;
  let negated = false;
  if (text.charAt(i) === "!" || text.charAt(i) === "^") {
    negated = true;
    i++;
  }
  const first = i;
  let items = "";
  let members = 0;
  let lone: string | undefined;
  let invalid = false;
  for (; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "]" && i > first) break;
    if (c === "[" && text.charAt(i + 1) === ":") {
      const close = text.indexOf(":]", i + 2);
      if (close >= 0) {
        const name = text.slice(i + 2, close);
        const body = posixClass(name);
        if (body === undefined) invalid = true;
        else items += body;
        members += 2;
        i = close + 1;
        continue;
      }
    }
    if (text.charAt(i + 1) === "-" && i + 2 < text.length && text.charAt(i + 2) !== "]") {
      const high = text.charAt(i + 2);
      if (c <= high) items += escapeInClass(c) + "-" + escapeInClass(high);
      members += 2;
      i += 2;
      continue;
    }
    items += escapeInClass(c);
    lone = c;
    members++;
  }
  if (i >= text.length) return undefined;
  if (invalid) return { end: i, source: "(?!)", literal: undefined };
  if (items === "") return { end: i, source: negated ? "[^]" : "(?!)", literal: undefined };
  if (!negated && members === 1 && lone !== undefined) return { end: i, source: escapeLiteral(lone), literal: lone };
  return { end: i, source: "[" + (negated ? "^" : "") + items + "]", literal: undefined };
}

interface Component {
  regexp: RegExp;
  // The component starts with a literal '.', so it may match dot files.
  dot: boolean;
}

// Compile only a single component. Nothing here may match across '/'.
function component(text: string): Component {
  let pattern = "^";
  let dot = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "*") {
      pattern += ".*";
      while (text.charAt(i + 1) === "*") i++;
      continue;
    }
    if (c === "?") {
      pattern += ".";
      continue;
    }
    if (c === "[") {
      const atom = parseClass(text, i);
      if (atom !== undefined) {
        if (i === 0 && atom.literal === ".") dot = true;
        pattern += atom.source;
        i = atom.end;
        continue;
      }
    }
    if (i === 0 && c === ".") dot = true;
    pattern += escapeLiteral(c);
  }
  return { regexp: new RegExp(pattern + "$", "su"), dot };
}

// fs.glob treats '\\' as a separator (Node enables minimatch's windowsPathsNoEscape), so it never escapes.
function separators(text: string): string {
  return text.split("\\").join("/");
}

// The choices of one brace group: "a,b", or a range "1..3" / "a..e" with an optional step (minimatch's brace-expansion).
function choices(body: string): string[] | undefined {
  if (body.includes(",")) return body.split(",");
  const m = /^(?:(-?\d+)\.\.(-?\d+)|([a-z])\.\.([a-z]))(?:\.\.(-?\d+))?$/i.exec(body);
  if (m === null) return undefined;
  const numeric = m[1] !== undefined;
  const first = numeric ? Number(m[1]) : body.charCodeAt(0);
  const last = numeric ? Number(m[2]) : m[4]!.charCodeAt(0);
  const step = Math.abs(Number(m[5] ?? 1)) || 1;
  // counted, not stepped to the end: past 2^53 adding the step changes nothing
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) throw new RangeError("Glob range out of bounds");
  const count = Math.floor(Math.abs(last - first) / step) + 1;
  if (count > 65536) throw new RangeError("Too many glob alternatives");
  // a leading zero on either end pads every number to the longer of the two
  const width = numeric && (/^-?0\d/.test(m[1]!) || /^-?0\d/.test(m[2]!)) ? Math.max(m[1]!.length, m[2]!.length) : 0;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const v = first <= last ? first + i * step : first - i * step;
    if (!numeric) out.push(String.fromCharCode(v));
    else out.push(v < 0 ? "-" + String(-v).padStart(width - 1, "0") : String(v).padStart(width, "0"));
  }
  return out;
}

// Expand alternatives before splitting components: {src/a,test/b} can span
// several directories. Limit expansion independently of directory depth.
function alternatives(patterns: string[]): string[] {
  const pending = patterns.slice();
  const result: string[] = [];
  while (pending.length > 0) {
    const text = pending.pop()!;
    const end = text.indexOf("}");
    const start = text.lastIndexOf("{", end);
    const group = start < 0 || end < 0 ? undefined : choices(text.slice(start + 1, end));
    if (group === undefined) {
      result.push(text);
      continue;
    }
    for (const choice of group) {
      if (pending.length + result.length >= 65536) throw new RangeError("Too many glob alternatives");
      pending.push(text.slice(0, start) + choice + text.slice(end + 1));
    }
  }
  return result;
}

class Segment {
  readonly recursive: boolean;
  // written out, no wildcard: the walk goes through a symbolic link that such a part names
  readonly literal: boolean;
  readonly hidden: boolean;
  readonly matcher: RegExp | undefined;
  readonly next: Segment | undefined;
  readonly directoryOnly: boolean;

  constructor(text: string, next: Segment | undefined, directoryOnly: boolean) {
    this.recursive = text === "**";
    this.literal = !magic(text);
    const parsed = this.recursive ? undefined : component(text);
    this.hidden = parsed?.dot ?? false;
    this.matcher = parsed?.regexp;
    this.next = next;
    this.directoryOnly = directoryOnly;
  }
}

function magic(part: string): boolean {
  return part.includes("*") || part.includes("?") || part.includes("[");
}

// "a/./b//c/../d" collapses to a/b/d; a '..' after a glob part stays (it cannot be resolved without a walk).
// Undefined: nothing is left, the pattern named only the directory it starts from.
function compile(text: string): Segment | undefined {
  const parts: string[] = [];
  for (const part of text.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      const last = parts[parts.length - 1];
      if (last !== undefined && last !== ".." && last !== "**" && !magic(last)) {
        parts.pop();
        continue;
      }
    }
    if (part === "**" && parts[parts.length - 1] === "**") continue;
    parts.push(part);
  }
  const directoryOnly = text.endsWith("/");
  let head: Segment | undefined;
  for (let i = parts.length - 1; i >= 0; i--) head = new Segment(parts[i]!, head, directoryOnly);
  return head;
}

class States {
  readonly active = new Set<Segment>();
  matched = false;
  // The directory itself was named by a pattern ending in '/' ("../"), so its hit is spelled with that slash.
  slash = false;

  add(segment: Segment | undefined, directory: boolean): void {
    if (segment === undefined) {
      this.matched = true;
      return;
    }
    if (!directory) return;
    this.active.add(segment);
    if (segment.recursive) this.add(segment.next, true);
  }

  // `linked`: the entry is a symbolic link to a directory, which only a literal part descends into.
  advance(name: string, directory: boolean, linked: boolean = false): States {
    const result = new States();
    for (const segment of this.active) {
      if (name.startsWith(".") && !segment.hidden) continue;
      if (segment.recursive) {
        if (directory) result.add(segment, true);
        if (segment.next === undefined && (directory || !segment.directoryOnly)) result.matched = true;
      } else if (segment.matcher!.test(name) && (directory || !segment.directoryOnly)) {
        result.add(segment.next, directory || (linked && segment.literal));
      }
    }
    return result;
  }
}

interface Directory {
  path: string;
  relative: string;
  include: States;
  exclude: States;
}

// Exclusion patterns are written in the coordinates of the results: relative to cwd, or starting with the same
// "../" prefix as the root they apply to, or absolute.
function exclusionsFor(root: string, texts: string[]): States {
  const states = new States();
  const prefix = root === "." ? "" : root === "/" ? "/" : root + "/";
  for (let text of texts) {
    while (text.startsWith("./")) text = text.slice(2);
    if (prefix === "") {
      if (text.startsWith("../") || text.startsWith("/")) continue;
    } else if (text.startsWith(prefix)) text = text.slice(prefix.length);
    else continue;
    const head = compile(text);
    if (head !== undefined) states.add(head, true);
  }
  return states;
}

class Walk {
  readonly pending: Directory[] = [];
  readonly entries: boolean;
  readonly filter: ((path: Match) => boolean) | undefined;

  constructor(patterns: Patterns, options?: GlobOptions | GlobDirentOptions) {
    const cwd = options?.cwd ?? ".";
    const base = resolve(__pathOf(cwd));
    this.entries = options?.withFileTypes === true;
    const exclude = options?.exclude;
    let exclusions: string[] = [];
    if (typeof exclude === "function") this.filter = exclude as (path: Match) => boolean;
    else if (exclude !== undefined) exclusions = alternatives(exclude.map(separators));
    const roots = new Map<string, States>();
    for (let text of alternatives((typeof patterns === "string" ? [patterns] : patterns).map(separators))) {
      if (text === "") continue;
      const slash = text.endsWith("/");
      let root = text.startsWith("/") ? "/" : ".";
      while (text.startsWith("../") || text.startsWith("./")) {
        if (text.startsWith("../")) root = join(root, "..");
        text = text.slice(text.indexOf("/") + 1);
      }
      let states = roots.get(root);
      if (states === undefined) {
        states = new States();
        roots.set(root, states);
        this.pending.push({ path: root === "/" ? "/" : join(base, root), relative: root, include: states, exclude: exclusionsFor(root, exclusions) });
      }
      const head = compile(text);
      if (head !== undefined) states.add(head, true);
      else if (slash && root !== ".") {
        // "../": the directory itself, spelled with its slash. "." and ".." name nothing.
        states.matched = true;
        states.slash = true;
      }
    }
  }

  // Which entries the exclude predicate is offered follows Node. Under a '**' every entry is offered (its Dirent
  // with withFileTypes, else its name, and a directory also its relative path as it is entered); otherwise only a
  // directory the walk descends into is offered, and only without withFileTypes, by its relative path. An entry that
  // just ends a plain pattern ("*.txt") is never offered.
  excluded(entry: Dirent, relative: string, directory: boolean, swept: boolean, descends: boolean): boolean {
    const filter = this.filter;
    if (filter === undefined) return false;
    if (this.entries) return swept && filter(entry);
    if (!swept) return directory && descends && filter(relative);
    if (filter(entry.name)) return true;
    return directory && relative !== entry.name && filter(relative);
  }

  visit(dir: Directory, list: DirentBatch): Match[] {
    const hits: Match[] = [];
    if (dir.include.matched && !dir.exclude.matched) {
      // The directory the walk started from: its Dirent is the last component of its absolute path.
      // Node spells only the single "../" with its slash ("../../" comes back as "../..").
      const spelled = dir.include.slash && dir.relative === ".." ? "../" : dir.relative;
      hits.push(this.entries ? new Dirent(basename(dir.path), dirname(dir.path), false, true, false) : spelled);
    }
    let swept = false;
    for (const segment of dir.include.active) if (segment.recursive) swept = true;
    for (const entry of decodeDirents(list, dir.path)) {
      const name = entry.name;
      // Never recursively descend into symbolic links, including cycles.
      const directory = entry.isDirectory();
      const linked = entry.isSymbolicLink() && linksToDirectory(join(dir.path, name));
      const include = dir.include.advance(name, directory, linked);
      if (!include.matched && include.active.size === 0) continue;
      const exclude = dir.exclude.advance(name, directory, linked);
      const relative = join(dir.relative, name);
      if (exclude.matched || this.excluded(entry, relative, directory, swept, include.active.size > 0)) continue;
      if (include.matched) {
        hits.push(this.entries ? entry : relative);
        include.matched = false;
      }
      if (include.active.size > 0) this.pending.push({ path: join(dir.path, name), relative, include, exclude });
    }
    return hits;
  }
}

function linksToDirectory(path: string): boolean {
  try { return statSync(path)!.isDirectory(); }
  catch { return false; } // a dangling link or a cycle
}

function missing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EACCES";
}

export function globSync(pattern: string | string[], options: GlobDirentOptions): Dirent[];
export function globSync(pattern: string | string[], options?: GlobOptions & { withFileTypes?: false }): string[];
export function globSync(pattern: string | string[], options: GlobOptions | GlobDirentOptions): (string | Dirent)[];
export function globSync(pattern: string | string[], options?: GlobOptions | GlobDirentOptions): Match[] {
  const walk = new Walk(pattern, options);
  const result: Match[] = [];
  while (walk.pending.length > 0) {
    const dir = walk.pending.pop()!;
    let list: DirentBatch;
    try { list = Fs.readDirectoryEntriesSync(dir.path); }
    catch (error) { if (missing(error)) continue; throw error; }
    for (const match of walk.visit(dir, list)) result.push(match);
  }
  return result;
}

export function glob(pattern: string | string[], options: GlobDirentOptions): AsyncGenerator<Dirent>;
export function glob(pattern: string | string[], options?: GlobOptions & { withFileTypes?: false }): AsyncGenerator<string>;
export function glob(pattern: string | string[], options: GlobOptions | GlobDirentOptions): AsyncGenerator<string | Dirent>;
export async function* glob(pattern: Patterns, options?: GlobOptions | GlobDirentOptions): AsyncGenerator<Match> {
  const walk = new Walk(pattern, options);
  while (walk.pending.length > 0) {
    const dir = walk.pending.pop()!;
    let list: DirentBatch;
    try { list = await Fs.readDirectoryEntries(dir.path); }
    catch (error) { if (missing(error)) continue; throw error; }
    for (const match of walk.visit(dir, list)) yield match;
  }
}
