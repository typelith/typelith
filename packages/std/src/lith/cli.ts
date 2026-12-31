import { const as abi, meta } from "lith:internal:core";
import { Process } from "lith:internal:system";
import { inspectValue } from "../text/console.js";
import { __objClassName, __objGet, __objHas, __objKeys, ObjectCtor$is } from "../values/object.js";
import { __cryptoView, __TypedArray } from "../binary/buffer.js";
import { __isPrimitive } from "../values/core.js";
import { __isMap, __isSet, liveKeys, liveVals } from "../collections/collections.js";
import { Date } from "../time/date.js";
import { RegExp } from "../text/regexp.js";
import { Error, TypeError } from "../values/errors.js";
import { Blob, File } from "../binary/blob.js";
import { AbortSignal } from "../streams/abort.js";
import { argv, env } from "./process.js";

export interface ArgOption {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
  default?: string | boolean | string[] | boolean[];
}
export interface ParseArgsConfig {
  args?: readonly string[];
  options?: Record<string, ArgOption>;
  strict?: boolean;
  allowPositionals?: boolean;
  allowNegative?: boolean;
  tokens?: boolean;
}
export interface ArgToken {
  kind: "option" | "positional" | "option-terminator";
  index: number;
  name?: string;
  rawName?: string;
  value?: string | undefined;
  inlineValue?: boolean | undefined;
}
export interface ParsedArgs {
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
  positionals: string[];
  tokens?: ArgToken[];
}

export function parseArgs(config: ParseArgsConfig = {}): ParsedArgs {
  const args = config.args ?? argv.slice(2);
  const options: Record<string, ArgOption> = config.options ?? {};
  const strict = config.strict !== false;
  const positional = config.allowPositionals ?? !strict;
  const values: ParsedArgs["values"] = {};
  const positionals: string[] = [];
  const tokens: ArgToken[] = [];
  const names = __objKeys(options);
  const short: Record<string, string> = {};
  for (const key of names) {
    const alias = options[key]!.short;
    if (alias !== undefined) {
      if (alias.length !== 1) throw new TypeError("Expected a single short option character");
      short[alias] = key;
    }
  }
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!ended && arg === "--") {
      tokens.push({ kind: "option-terminator", index: i });
      ended = true;
      continue;
    }
    if (ended || !arg.startsWith("-") || arg === "-") {
      if (!positional) throw new TypeError("Unexpected argument '" + arg + "'");
      positionals.push(arg);
      tokens.push({ kind: "positional", index: i, value: arg });
      continue;
    }
    const long = arg.startsWith("--");
    const eq = long ? arg.indexOf("=") : -1;
    const index = i;
    for (let j = long ? 2 : 1; j < arg.length; j++) {
      const raw = long ? arg.slice(2, eq < 0 ? arg.length : eq) : arg.charAt(j);
      const name = long ? raw : short[raw] ?? raw;
      const rawName = (long ? "--" : "-") + raw;
      const own = __objHas(options, name) ? options[name] : undefined;
      const negatable = config.allowNegative === true && name.startsWith("no-");
      const base = negatable && __objHas(options, name.slice(3)) ? options[name.slice(3)] : undefined;
      if (strict && !own && base?.type !== "boolean") throw new TypeError("Unknown option '" + rawName + "'");
      let value: string | undefined;
      let inlineValue: boolean | undefined;
      if (eq >= 0) {
        if (strict && (own ?? base)?.type === "boolean") throw new TypeError(rawName + " does not take an argument");
        value = arg.slice(eq + 1);
        inlineValue = true;
      } else if (own?.type === "string") {
        inlineValue = !long && j + 1 < arg.length;
        value = inlineValue ? arg.slice(j + 1) : args[++i];
        if (strict && (value === undefined || (!inlineValue && value.startsWith("-") && value !== "-"))) {
          throw new TypeError("Expected argument for " + rawName);
        }
      }
      // Without a value "no-x" always means x: false, also where the options declare neither or "no-x" itself.
      const negative = negatable && value === undefined;
      const key = negative ? name.slice(3) : name;
      tokens.push({ kind: "option", name: key, rawName, index, value, inlineValue });
      const result = value ?? !negative;
      if (name !== "__proto__") {
        if ((negative ? base : own)?.multiple) {
          const list = values[key] as (string | boolean)[] | undefined;
          if (list === undefined) values[key] = [result];
          else list.push(result);
        } else values[key] = result;
      }
      if (long || own?.type === "string") break;
    }
  }
  for (const name of names) {
    const fallback = options[name]!.default;
    if (name !== "__proto__" && fallback !== undefined && !__objHas(values, name)) values[name] = fallback;
  }
  if (config.tokens) return { values, positionals, tokens };
  return { values, positionals };
}

export interface StyleOptions {
  validateStream?: boolean;
  stream?: { isTTY?: boolean };
}
function styleCode(name: string): number {
  const effects = ["reset", "bold", "dim", "italic", "underline", "blink", "", "inverse", "hidden", "strikethrough"];
  const index = effects.indexOf(name);
  if (index >= 0 && index !== 6) return index;
  if (name === "doubleunderline") return 21;
  if (name === "overline") return 53;
  const bg = name.startsWith("bg");
  const color = bg ? name.slice(2).toLowerCase() : name;
  const bright = color.endsWith("bright") || color.endsWith("Bright");
  const base = bright ? color.slice(0, -6) : color;
  if (base === "gray" || base === "grey") return bg ? 100 : 90;
  const i = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].indexOf(base);
  if (i < 0) throw new TypeError("Unknown text style " + name);
  return i + (bg ? 40 : 30) + (bright ? 60 : 0);
}
/** The stream styleText looks at when it is given none. */
function colorOutput(): boolean {
  return env["TERM"] !== "dumb" && Process.terminalSize(1).columns !== undefined;
}
export function styleText(format: string | readonly string[], text: string, options?: StyleOptions): string {
  const force = env["FORCE_COLOR"];
  const use = options?.validateStream === false || (force !== undefined ?
    force !== "0" && force !== "false" : (options?.stream === undefined ? colorOutput() : options.stream.isTTY === true) && !env["NO_COLOR"] && !env["NODE_DISABLE_COLORS"]);
  const names = typeof format === "string" ? [format] : format;
  let open = "";
  let close = "";
  for (const name of names) {
    const n = styleCode(name);
    const end = n >= 90 ? (n >= 100 ? 49 : 39) : n === 53 ? 55 : n >= 40 ? 49 : n >= 30 ? 39 :
      n === 21 ? 24 : n === 0 ? 0 : n <= 2 ? 22 : n + 20;
    open += "\x1b[" + n + "m";
    close = "\x1b[" + end + "m" + close;
  }
  return use ? open + text + close : text;
}

// Terminal cells. A variation selector or a combining mark does not add a cell.
export function stringWidth(input: string): number {
  const s = input.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  let width = 0;
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i)!;
    if (cp > 65535) i++;
    if (cp >= 0x200b && cp <= 0x200f) continue;
    if (cp < 32 || (cp >= 127 && cp < 160) || (cp >= 0x300 && /^[\p{Mn}\p{Me}]/u.test(String.fromCodePoint(cp)))) continue;
    const wide = cp >= 0x1100 && (cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff01 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd));
    width += wide ? 2 : 1;
  }
  return width;
}

export function inspect(value: unknown, options?: { depth?: number | null }): string {
  return inspectValue(value, options?.depth === null ? Infinity : options?.depth ?? 2);
}
// Match entire entries, consuming each candidate once. Structurally equal keys
// may occur multiple times with different values.
function unordered(ak: unknown[], bk: unknown[], av: unknown[] | null, bv: unknown[] | null,
                   left: unknown[], right: unknown[]): boolean {
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    let j = i;
    while (j < bk.length) {
      if (equal(ak[i], bk[j], left, right) &&
          (av === null || bv === null || equal(av[i], bv[j], left, right))) break;
      j++;
    }
    if (j === bk.length) return false;
    // liveKeys/liveVals are snapshots. Move the unused candidate forward.
    bk[j] = bk[i];
    if (bv !== null) bv[j] = bv[i];
  }
  return true;
}

// The keys that are not found by identity: a primitive in both collections pairs with itself, so only the others are
// searched for (the search alone is quadratic on large collections in different orders).
function unpaired(keys: unknown[], other: { has(key: unknown): boolean }): unknown[] {
  return keys.filter(k => !(__isPrimitive(k) && other.has(k)));
}

function contents(a: unknown, b: unknown, left: unknown[], right: unknown[]): boolean {
  if (a instanceof Date && b instanceof Date) {
    if (!ObjectCtor$is(a.getTime(), b.getTime())) return false;
  } else if (a instanceof RegExp && b instanceof RegExp) {
    if (a.source !== b.source || a.flags !== b.flags || a.lastIndex !== b.lastIndex) return false;
  } else if (__isMap(a) && __isMap(b)) {
    if (a.size !== b.size) return false;
    const ak = unpaired(liveKeys(a.table), b), bk = unpaired(liveKeys(b.table), a);
    for (const k of liveKeys(a.table)) if (__isPrimitive(k) && b.has(k) && !equal(a.get(k), b.get(k), left, right)) return false;
    if (!unordered(ak, bk, ak.map(k => a.get(k)), bk.map(k => b.get(k)), left, right)) return false;
  } else if (__isSet(a) && __isSet(b)) {
    if (a.size !== b.size || !unordered(unpaired(liveKeys(a.table), b), unpaired(liveKeys(b.table), a), null, null, left, right)) return false;
  } else if (a instanceof Blob && b instanceof Blob) {
    // what Node tells apart: not the bytes
    if (a.size !== b.size || a.type !== b.type) return false;
    if (a instanceof File && b instanceof File && (a.name !== b.name || a.lastModified !== b.lastModified)) return false;
  } else if (a instanceof AbortSignal && b instanceof AbortSignal) {
    if (a.aborted !== b.aborted) return false;
  } else if (a instanceof URL && b instanceof URL) {
    if (a.href !== b.href) return false; // its state is not in enumerable fields
  } else if (a instanceof Error && b instanceof Error) {
    if (a.name !== b.name || a.message !== b.message || __objHas(a, "cause") !== __objHas(b, "cause") ||
        !equal(a.cause, b.cause, left, right) || !equal(__objGet(a, "errors"), __objGet(b, "errors"), left, right)) return false;
  } else {
    // Borrow only the visible byte windows. The class check distinguishes
    // element types, and byte comparison preserves signed zero and NaN payloads.
    const x = __cryptoView(a, false);
    const y = __cryptoView(b, false);
    if (x !== null || y !== null) {
      if (x === null || y === null || x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) {
        if (__TypedArray.__iterElement(x, i) !== __TypedArray.__iterElement(y, i)) return false;
      }
    }
  }
  const keys = __objKeys(a);
  if (keys.length !== __objKeys(b).length) return false;
  for (const key of keys) {
    if (!__objHas(b, key) || !equal(__objGet(a, key), __objGet(b, key), left, right)) return false;
  }
  return true;
}

function equal(a: unknown, b: unknown, left: unknown[], right: unknown[]): boolean {
  if (ObjectCtor$is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (__objClassName(a) !== __objClassName(b)) return false;
  // Promise, WeakMap and WeakSet have no observable contents and no own keys: distinct instances are never equal (the
  // identity case was answered by Object.is above), instead of falling into the empty-keys path below.
  const brand = meta.stdBrand(a);
  if (brand === abi.BRAND_PROMISE || brand === abi.BRAND_WEAK_MAP || brand === abi.BRAND_WEAK_SET) return false;
  if (Array.isArray(a) && (!Array.isArray(b) || a.length !== b.length)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const seen = left.indexOf(a);
  if (seen >= 0 || right.includes(b)) return seen >= 0 && right[seen] === b;
  // Unwind failed candidates too, before trying another Map/Set pairing.
  left.push(a);
  right.push(b);
  const result = contents(a, b, left, right);
  left.pop();
  right.pop();
  return result;
}
export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  return equal(a, b, [], []);
}
