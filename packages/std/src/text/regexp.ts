import { substitute } from "../values/substitute.js";
import { SHOWN_TEXT, __PlatformObject, __Shown } from "../values/platform.js";
import type { Opaque } from "lith:internal:system";
import { regexCreate, regexBits, regexSource, regexFlags, regexExec, regexFind, objectExtGet } from "lith:internal:runtime";
import { internal, nonEnumerable, arr, is, f64, str } from "lith:internal:core";
import { __IteratorBase, type __IterResult } from "../collections/iter.js";
import { SyntaxError, TypeError } from "../values/errors.js";
import { __rt_toString } from "../values/core.js";
import { __isWhiteSpace, __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __StrBuf } from "../values/util.js";

type Match = (string | undefined)[];
const MAX_LENGTH = 9007199254740991;

function invalidPattern(): never {
  throw new SyntaxError("Invalid regular expression");
}

export class RegExp extends __PlatformObject {
  readonly #handle: Opaque;
  @nonEnumerable lastIndex: number = 0;

  constructor(pattern?: string | RegExp, flags?: string) {
    super();
    if (pattern instanceof RegExp && flags === undefined) {
      this.#handle = pattern.#handle;
      return;
    }
    const source = pattern instanceof RegExp ? pattern.source : pattern === undefined ? "" : pattern;
    const options = flags === undefined ? "" : flags;
    this.#handle = regexCreate(source, options, invalidPattern) as Opaque;
  }

  get source(): string { return regexSource(this.#handle); }
  get flags(): string { return regexFlags(this.#handle); }
  get hasIndices(): boolean { return (regexBits(this.#handle) & 1) !== 0; }
  get global(): boolean { return (regexBits(this.#handle) & 2) !== 0; }
  get ignoreCase(): boolean { return (regexBits(this.#handle) & 4) !== 0; }
  get multiline(): boolean { return (regexBits(this.#handle) & 8) !== 0; }
  get dotAll(): boolean { return (regexBits(this.#handle) & 16) !== 0; }
  get unicode(): boolean { return (regexBits(this.#handle) & 32) !== 0; }
  get unicodeSets(): boolean { return (regexBits(this.#handle) & 64) !== 0; }
  get sticky(): boolean { return (regexBits(this.#handle) & 128) !== 0; }

  @internal static execAt(re: RegExp, s: string, from: number): Match | null {
    return from > str.len(s) ? null : regexExec(re.#handle, s, from) as Match | null;
  }
  @internal static search(re: RegExp, s: string): number { return regexFind(re.#handle, s, 0, false); }

  exec(s: string): Match | null {
    const stateful = this.global || this.sticky;
    const match = RegExp.execAt(this, s, stateful ? toLength(this.lastIndex) : 0);
    if (stateful) this.lastIndex = match === null ? 0 : start(match) + width(match);
    return match;
  }

  test(s: string): boolean {
    const stateful = this.global || this.sticky;
    const from = stateful ? toLength(this.lastIndex) : 0;
    const end = from > str.len(s) ? -1 : regexFind(this.#handle, s, from, true);
    if (stateful) this.lastIndex = end < 0 ? 0 : end;
    return end >= 0;
  }

  @internal override __clone(): RegExp { return new RegExp(this); }
  @internal override __shown(): __Shown {
    const name = str.concat(str.concat(str.concat("/", this.source), "/"), this.flags);
    return new __Shown(SHOWN_TEXT, [], name, name);
  }

  toString(): string { return "/" + this.source + "/" + this.flags; }
  static escape(s: string): string { return escapeString(s); }
}

export { RegExp as __lib_RegExp };

/** `RegExp(pattern, flags)` without `new`: a regular expression without other flags is returned as it is. */
function RegExp$call(pattern?: string | RegExp, flags?: string): RegExp {
  return pattern instanceof RegExp && flags === undefined ? pattern : new RegExp(pattern, flags);
}

export { RegExp$call as __lib_call_RegExp };

export function __rt_regexFromPattern(pattern?: string | RegExp, flags?: string): RegExp {
  return new RegExp(pattern, flags);
}

function start(m: Match): number { return objectExtGet(m, "index") as number; }
function width(m: Match): number { return str.len(arr.get(m, 0) as string); }

function advance(s: string, i: number, re: RegExp): number {
  if (!(re.unicode || re.unicodeSets) || i + 1 >= str.len(s)) return i + 1;
  return isHi(str.code(s, i)) && isLo(str.code(s, i + 1)) ? i + 2 : i + 1;
}

function nextIndex(s: string, m: Match, re: RegExp): number {
  const pos = start(m);
  const n = width(m);
  return n === 0 ? advance(s, pos, re) : pos + n;
}

export function __rx_match(re: RegExp, s: string): Match | null {
  if (!re.global) return re.exec(s);
  re.lastIndex = 0;
  const out = arr.alloc(0) as Match;
  let from = 0;
  while (from <= str.len(s)) {
    const m = RegExp.execAt(re, s, from);
    if (m === null) break;
    arr.push(out, arr.get(m, 0));
    from = nextIndex(s, m, re);
  }
  return arr.len(out) === 0 ? null : out;
}

export function __rx_matchAll(re: RegExp, s: string): __RegExpStringIterator {
  if (!re.global) throw new TypeError("String.prototype.matchAll called with a non-global RegExp argument");
  return new __RegExpStringIterator(re, s);
}

// No return() method: a caller can resume this iterator after breaking out of a loop.
export class __RegExpStringIterator extends __IteratorBase {
  override get "@@toStringTag"(): string { return "RegExp String Iterator"; }
  readonly #re: RegExp;
  #subject: string | null;

  constructor(re: RegExp, s: string) {
    super();
    this.#re = new RegExp(re);
    this.#re.lastIndex = toLength(re.lastIndex);
    this.#subject = s;
  }

  next(): __IterResult {
    const s = this.#subject;
    if (s === null) return { value: undefined, done: true };
    const re = this.#re;
    const m = RegExp.execAt(re, s, re.lastIndex);
    if (m === null) {
      this.#subject = null;
      return { value: undefined, done: true };
    }
    re.lastIndex = nextIndex(s, m, re);
    return { value: m, done: false };
  }

  "@@iterator"(): __RegExpStringIterator { return this; }
}

export function __rx_split(re: RegExp, s: string, limit?: number): string[] {
  const lim = limit === undefined ? 4294967295 : f64.toUint32(limit);
  const out = arr.alloc(0) as string[];
  if (lim === 0) return out;
  const size = str.len(s);
  if (size === 0) {
    if (RegExp.search(re, s) < 0) arr.push(out, s);
    return out;
  }
  let p = 0;
  let q = 0;
  while (q < size) {
    const m = RegExp.execAt(re, s, q);
    if (m === null) {
      if (!re.sticky) break;
      q = advance(s, q, re);
      continue;
    }
    q = start(m);
    if (q >= size) break;
    const end = q + width(m);
    if (end === p) {
      q = advance(s, q, re);
      continue;
    }
    arr.push(out, str.slice(s, p, q));
    if (arr.len(out) === lim) return out;
    p = end;
    for (let g = 1; g < arr.len(m); g++) {
      arr.push(out, arr.get(m, g));
      if (arr.len(out) === lim) return out;
    }
    q = p;
  }
  arr.push(out, str.slice(s, p, size));
  return out;
}

type RxReplacer = (...args: unknown[]) => unknown;

// Each match owns its captures. No matcher state survives across a callback.
export function __rx_replace(re: RegExp, s: string, replacement: unknown, all: boolean): string {
  const global = re.global;
  if (all && !global) throw new TypeError("replaceAll must be called with a global RegExp");
  if (global) re.lastIndex = 0;
  let out: __StrBuf | null = null;
  let next = 0;
  let from = 0;
  while (from <= str.len(s)) {
    const m = global ? RegExp.execAt(re, s, from) : re.exec(s);
    if (m === null) break;
    const pos = start(m);
    const end = pos + width(m);
    from = nextIndex(s, m, re);
    if (out === null) out = new __StrBuf(str.len(s));
    out.range(s, next, pos);
    if (is.string(replacement)) {
      substitute(out, s, m, pos, end, replacement as string);
    } else {
      const args = m as unknown[];
      arr.push(args, pos);
      arr.push(args, s);
      const groups = objectExtGet(m, "groups");
      if (groups !== undefined) arr.push(args, groups);
      out.puts(__rt_toString((replacement as RxReplacer).apply(undefined, args)));
    }
    next = end;
    if (!global) break;
  }
  if (out === null) return s;
  out.range(s, next, str.len(s));
  return out.done();
}

function isHi(c: number): boolean {
  return (c & 0xfc00) === 0xd800;
}
function isLo(c: number): boolean {
  return (c & 0xfc00) === 0xdc00;
}

function hex(out: __StrBuf, v: number, digits: number): void {
  for (let k = digits - 1; k >= 0; k--) {
    const d = (v >> (4 * k)) & 15;
    out.put(d < 10 ? 48 + d : 87 + d);
  }
}

function toLength(x: number): number {
  const n = __toIntegerOrInfinity(x);
  if (n <= 0) return 0;
  return n > MAX_LENGTH ? MAX_LENGTH : n;
}

// EncodeForRegExpEscape (RegExp.escape)
function escapeString(s: string): string {
  const len = str.len(s);
  const out = new __StrBuf(len * 2);
  for (let i = 0; i < len; i++) {
    const c = str.code(s, i);
    if (i === 0 && ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) {
      out.put(92);
      out.put(120);
      hex(out, c, 2);
      continue;
    }
    // SyntaxCharacter and "/"
    if (c === 94 || c === 36 || c === 92 || c === 46 || c === 42 || c === 43 || c === 63 || c === 40 || c === 41 ||
      c === 91 || c === 93 || c === 123 || c === 125 || c === 124 || c === 47) {
      out.put(92);
      out.put(c);
      continue;
    }
    // ControlEscape
    if (c >= 9 && c <= 13) {
      out.put(92);
      out.put(c === 9 ? 116 : c === 10 ? 110 : c === 11 ? 118 : c === 12 ? 102 : 114);
      continue;
    }
    let lone = false;
    if (c >= 0xd800 && c <= 0xdfff) {
      const pair = c <= 0xdbff && i + 1 < len && str.code(s, i + 1) >= 0xdc00 && str.code(s, i + 1) <= 0xdfff;
      if (pair) {
        out.put(c);
        out.put(str.code(s, i + 1));
        i++;
        continue;
      }
      lone = true;
    }
    // otherPunctuators ",-=<>#&!%:;@~'`\"", WhiteSpace, LineTerminator, lone surrogates
    const punct = c === 44 || c === 45 || c === 61 || c === 60 || c === 62 || c === 35 || c === 38 || c === 33 ||
      c === 37 || c === 58 || c === 59 || c === 64 || c === 126 || c === 39 || c === 96 || c === 34;
    if (punct || lone || __isWhiteSpace(c)) {
      out.put(92);
      if (c <= 0xff) {
        out.put(120);
        hex(out, c, 2);
      } else {
        out.put(117);
        hex(out, c, 4);
      }
      continue;
    }
    out.put(c);
  }
  return out.done();
}
