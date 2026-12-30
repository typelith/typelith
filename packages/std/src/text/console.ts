import { arr, big, const as abi, bytes as storageBytes, is, f64, meta, str } from "lith:internal:core";
// console.log / console.error: formats arguments like Node's util.format (a port of the
// relevant parts of lib/internal/util/inspect.js with default options: depth 2,
// breakLength 80, compact 3, maxArrayLength 100) and hands the line to the host.

import { hostWrite, objectGetOwn, objectHasProperty, reflectClassBase, stringEncodeUtf8, stringUtf8Length, tableCursor, tableNextKey, tableNextValue, tableSize, tableStep } from "lith:internal:runtime";
import { Function$name } from "../values/function.js";
import { Map, Set, __isMap, __isSet } from "../collections/collections.js";
import { __arrayJoin, __className, __weakBrand, __dateString, __regexpInspect, __toNumber, __rt_toString, __typedArrayInspect } from "../values/core.js";
import { __StrBuf, __strOfCode } from "../values/util.js";
import { __numberToString, parseFloat, parseInt } from "../numbers/numconv.js";
import { Math$round } from "../numbers/math.js";
import { __cellWidth } from "./cell-width.js";
import { String$padEnd, String$padStart } from "./string.js";
import { Error, ReferenceError, TypeError, __errorToString } from "../values/errors.js";
import { __copyKeys, __isModuleNamespace, __objAccessor, __objClassName, __objHas, __objValue } from "../values/object.js";
import { stringifyWithGap } from "../serialization/json.js";
// One byte buffer: the UTF-8 of the message plus the newline, handed to the host in a single write.
function log(level: number, message: string): void {
  const length = stringUtf8Length(message);
  const bytes = storageBytes.alloc(length + 1);
  stringEncodeUtf8(message, bytes, 0, length);
  storageBytes.store8(bytes, length, 10);
  hostWrite(level === 1 || level === 2 ? 2 : 1, bytes, length + 1);
}

const BREAK_LENGTH = 80;
const COMPACT = 3;
const MAX_ARRAY_LENGTH = 100;
const MAX_DEPTH = 2;

class InspectCtx {
  indentationLvl: number;
  currentDepth: number;
  depth: number;
  seen: unknown[];
  // targets of [Circular *n] references, n = index + 1
  circular: unknown[];
  // %o: an array shows its length too
  showHidden: boolean;
  constructor(depth: number, showHidden: boolean) {
    this.showHidden = showHidden;
    this.circular = arr.alloc(0);
    this.indentationLvl = 0;
    this.currentDepth = 0;
    this.depth = depth;
    this.seen = arr.alloc(0);
  }
}

function cat(a: string, b: string): string {
  return str.concat(a, b);
}

function spaces(n: number): string {
  return __strOfCode(32, n);
}

function strHas(s: string, c: number): boolean {
  const n = str.len(s);
  for (let i = 0; i < n; i++) {
    if (str.code(s, i) === c) return true;
  }
  return false;
}

function hasDollarBrace(s: string): boolean {
  const n = str.len(s);
  for (let i = 0; i + 1 < n; i++) {
    if (str.code(s, i) === 36 && str.code(s, i + 1) === 123) return true;
  }
  return false;
}

// util.inspect's strEscape: quote with ', " or ` and escape control characters.
function quoteString(str_: string): string {
  let quote = 39;
  if (strHas(str_, 39)) {
    if (!strHas(str_, 34)) quote = 34;
    else if (!strHas(str_, 96) && !hasDollarBrace(str_)) quote = 96;
  }
  const len = str.len(str_);
  const out = new __StrBuf(len + 2);
  out.put(quote);
  for (let i = 0; i < len; i++) {
    const c = str.code(str_, i);
    if ((c === 39 && quote === 39) || c === 92 || c < 32 || (c > 126 && c < 160)) {
      if (c === 39) out.puts("\\'");
      else if (c === 92) out.puts("\\\\");
      else if (c === 8) out.puts("\\b");
      else if (c === 9) out.puts("\\t");
      else if (c === 10) out.puts("\\n");
      else if (c === 12) out.puts("\\f");
      else if (c === 13) out.puts("\\r");
      else {
        out.puts("\\x");
        out.putHex(c, 2, true);
      }
    } else if (c >= 0xd800 && c <= 0xdfff) {
      let paired = false;
      if (c <= 0xdbff && i + 1 < len) {
        const d = str.code(str_, i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) paired = true;
      }
      if (paired) {
        out.put(c);
        out.put(str.code(str_, i + 1));
        i++;
      } else {
        out.puts("\\u");
        out.putHex(c, 4, false);
      }
    } else {
      out.put(c);
    }
  }
  out.put(quote);
  return out.done();
}

function formatNumber(x: number): string {
  if (x === 0 && f64.hiBits(x) >= 2147483648) return "-0";
  return __numberToString(x);
}

function circularIndex(ctx: InspectCtx, v: unknown): number {
  const n = arr.len(ctx.circular);
  for (let i = 0; i < n; i++) {
    if (arr.get(ctx.circular, i) === v) return i + 1;
  }
  return 0;
}

function circularRef(ctx: InspectCtx, v: unknown): string {
  let i = circularIndex(ctx, v);
  if (i === 0) {
    const n = arr.len(ctx.circular);
    arr.push(ctx.circular, v);
    i = n + 1;
  }
  return cat(cat("[Circular *", __numberToString(i)), "]");
}

function seenHas(ctx: InspectCtx, v: unknown): boolean {
  const n = arr.len(ctx.seen);
  for (let i = 0; i < n; i++) {
    if (arr.get(ctx.seen, i) === v) return true;
  }
  return false;
}

function pushStr(a: string[], s: string): void {
  const n = arr.len(a);
  arr.push(a, s);
}

function pushSeen(ctx: InspectCtx, v: unknown): void {
  const n = arr.len(ctx.seen);
  arr.push(ctx.seen, v);
}

function remainingText(remaining: number): string {
  return cat(cat("... ", __numberToString(remaining)), remaining > 1 ? " more items" : " more item");
}

function functionHeader(v: unknown): string {
  const name = Function$name(v);
  return cat(cat("[", __className(v)), str.equals(name, "") ? " (anonymous)]" : cat(cat(": ", name), "]"));
}
function classHeader(v: unknown, base: unknown): string {
  const own = objectGetOwn(v, "name"); // a static member
  const name = is.string(own) ? own as string : Function$name(v);
  const header = cat("[class ", str.equals(name, "") ? "(anonymous)" : name);
  return cat(is.string(base) && str.len(base as string) > 0 ? cat(cat(header, " extends "), base as string) : header, "]");
}

function formatValue(ctx: InspectCtx, v: unknown, recurseTimes: number): string {
  if (is.string(v)) return quoteString(v as string);
  if (is.number(v)) return formatNumber(v as number);
  if (is.bigint(v)) return cat(big.toString(v as bigint, 10), "n");
  if (is.boolean(v)) return (v as boolean) ? "true" : "false";
  if (is.undefined(v)) return "undefined";
  if (is.null(v)) return "null";
  if (is.function(v)) {
    const base = reflectClassBase(v);
    return is.undefined(base) ? functionHeader(v) : formatObject(ctx, v, recurseTimes, classHeader(v, base));
  }
  const typed = __typedArrayInspect(v, MAX_ARRAY_LENGTH + 1);
  if (typed !== null) {
    const typedName = arr.get(typed, 0) as string;
    const values = arr.get(typed, 1) as number[];
    const length = arr.get(typed, 2) as number;
    const cls = __className(v);
    const subclass = !str.equals(cls, typedName);
    let prefix = cat(cat(cat(cls, "("), __numberToString(length)), ")");
    if (subclass) prefix = cat(cat(cat(prefix, " ["), typedName), "]");
    if (length === 0) return cat(prefix, " []");
    if (recurseTimes > ctx.depth) return subclass ? cat(cat(cat(cat("[", cls), " ["), typedName), "]]") : cat(cat("[", typedName), "]");
    const output = arr.alloc(0) as string[];
    const len = length < MAX_ARRAY_LENGTH ? length : MAX_ARRAY_LENGTH;
    for (let i = 0; i < len; i++) pushStr(output, formatNumber(arr.get(values, i) as number));
    if (length > len) pushStr(output, remainingText(length - len));
    ctx.currentDepth = recurseTimes + 1;
    return reduceToSingleString(ctx, output, cat(prefix, " ["), "]", true, recurseTimes + 1, values as unknown[], v);
  }
  const isArr = is.array(v);
  const isMap = __isMap(v);
  const isSet = __isSet(v);
  if (!isArr && !isMap && !isSet) {
    // Date: ISO form or Invalid Date (Node's inspect)
    const ds = __dateString(v, true);
    if (ds !== null) return ds;
    // a RegExp prints as /source/flags (std's RegExp class, identified by its static brand)
    const rs = __regexpInspect(v);
    if (rs !== null) return rs;
    return formatObject(ctx, v, recurseTimes);
  }
  if (seenHas(ctx, v)) return circularRef(ctx, v);
  // empty containers print in full even beyond the depth limit
  if (isArr && arr.len(v as unknown[]) === 0) return ctx.showHidden ? "[ [length]: 0 ]" : "[]";
  if (isMap && (v as Map<unknown, unknown>).size === 0) return "Map(0) {}";
  if (isSet && (v as Set<unknown>).size === 0) return "Set(0) {}";
  if (recurseTimes > ctx.depth) {
    if (isArr) return "[Array]";
    if (isMap) return "[Map]";
    return "[Set]";
  }
  recurseTimes += 1;
  let braceOpen = "[";
  let braceClose = "]";
  const output = arr.alloc(0) as string[];
  if (isArr) {
    const arr_ = v as unknown[];
    const valLen = arr.len(arr_);
    pushSeen(ctx, v);
    ctx.currentDepth = recurseTimes;
    const len = valLen < MAX_ARRAY_LENGTH ? valLen : MAX_ARRAY_LENGTH;
    for (let i = 0; i < len; i++) {
      const e = arr.get(arr_, i);
      if (is.undefined(e)) {
        pushStr(output, "undefined");
      } else {
        ctx.indentationLvl += 2;
        pushStr(output, formatValue(ctx, e, recurseTimes));
        ctx.indentationLvl -= 2;
      }
    }
    if (valLen > len) pushStr(output, remainingText(valLen - len));
    if (ctx.showHidden) pushStr(output, cat("[length]: ", __numberToString(valLen)));
  } else {
    const table = isMap ? (v as Map<unknown, unknown>).table : (v as Set<unknown>).table;
    const size = tableSize(table);
    const prefix = cat(cat(isMap ? "Map(" : "Set(", __numberToString(size)), ") ");
    const cursor = tableCursor();
    braceOpen = cat(prefix, "{");
    braceClose = "}";
    pushSeen(ctx, v);
    ctx.currentDepth = recurseTimes;
    const len = size < MAX_ARRAY_LENGTH ? size : MAX_ARRAY_LENGTH;
    ctx.indentationLvl += 2;
    for (let i = 0; i < len && tableStep(table, cursor); i++) {
      let s = formatValue(ctx, tableNextKey(table, cursor), recurseTimes);
      if (isMap) s = cat(cat(s, " => "), formatValue(ctx, tableNextValue(table, cursor), recurseTimes));
      pushStr(output, s);
    }
    if (size > len) pushStr(output, remainingText(size - len));
    ctx.indentationLvl -= 2;
  }
  arr.setLen(ctx.seen, arr.len(ctx.seen) - 1);
  return reduceToSingleString(ctx, output, braceOpen, braceClose, isArr, recurseTimes, isArr ? (v as unknown[]) : undefined, v);
}

// util.inspect's keyStrRegExp: /^[a-zA-Z_][a-zA-Z_0-9]*$/
function isIdentifierKey(k: string): boolean {
  const n = str.len(k);
  if (n === 0) return false;
  for (let i = 0; i < n; i++) {
    const c = str.code(k, i);
    const alpha = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
    if (!alpha && !(i > 0 && c >= 48 && c <= 57)) return false;
  }
  return true;
}

// Avoid pulling the RegExp replacement path into console output.
function indentLines(text: string, level: number): string {
  if (level === 0 || !strHas(text, 10)) return text;
  const out = new __StrBuf(str.len(text));
  const padding = spaces(level);
  for (let i = 0; i < str.len(text); i++) {
    const c = str.code(text, i);
    out.put(c);
    if (c === 10) out.puts(padding);
  }
  return out.done();
}

// Object.keys, then the members named by well-known symbols, as Node lists them.
function inspectedKeys(v: unknown): string[] {
  const keys = __copyKeys(v);
  let symbols: string[] | null = null;
  let n = 0;
  for (let i = 0; i < arr.len(keys); i++) {
    const k = arr.get(keys, i) as string;
    if (isSymbolKey(k)) pushStr(symbols ??= [], k);
    else arr.set(keys, n++, k);
  }
  if (symbols !== null) for (let i = 0; i < arr.len(symbols); i++) arr.set(keys, n + i, arr.get(symbols, i));
  return keys;
}
function isSymbolKey(k: string): boolean {
  if (str.len(k) < 2 || str.code(k, 0) !== 64) return false;
  switch (k) {
    case "@\x01iterator": case "@\x01asyncIterator": case "@\x01dispose": case "@\x01asyncDispose": case "@\x01toPrimitive": case "@\x01toStringTag":
      return true;
    default:
      return false;
  }
}

// Not String.prototype.endsWith, which knows RegExp and would bring it into every program that prints.
function endsWithError(name: string): boolean {
  const start = str.len(name) - 5;
  return start >= 0 && str.equals(str.slice(name, start, start + 5), "Error");
}

// Node puts the name of the class before the text of an error that has a name of its base: `V [Error]: bad`, and
// `NotFoundError: bad` where the name of the class says that it is an error.
function errorHeader(text: string, name: string, cls: string): string {
  const n = str.len(name);
  if (str.equals(cls, name) || str.len(cls) === 0 || !endsWithError(name) || str.indexOf(text, name, 0) !== 0) return text;
  const next = str.len(text) === n ? 58 : str.code(text, n);
  if (next !== 58 && next !== 10) return text;
  return cat(str.indexOf(cls, name, 0) >= 0 ? cls : cat(cat(cat(cls, " ["), name), "]"), str.slice(text, n, str.len(text)));
}

// A namespace object can read its exports through getters, and before the module has run they throw.
function moduleMember(ctx: InspectCtx, ns: unknown, keys: string[], i: number, recurseTimes: number): string {
  let value: unknown;
  try {
    value = __objValue(ns, keys, i);
  } catch (e) {
    if (e instanceof ReferenceError) return "<uninitialized>";
    throw e;
  }
  return formatValue(ctx, value, recurseTimes);
}

function formatObject(ctx: InspectCtx, v: unknown, recurseTimes: number, classText = ""): string {
  if (seenHas(ctx, v)) return circularRef(ctx, v);
  const cls = __objClassName(v);
  const weak = __weakBrand(v);
  if (weak !== null) {
    return recurseTimes > ctx.depth ? cat(cat("[", weak), "]") : cat(weak, " { <items unknown> }");
  }
  const keys = inspectedKeys(v);
  const promise = meta.stdBrand(v) === abi.BRAND_PROMISE;
  const module = str.len(cls) === 0 && __isModuleNamespace(v);
  let header = module ? "[Module: null prototype]" : cls;
  let visible = arr.len(keys);
  let multiline = false;
  if (v instanceof Error) {
    const stack = v.stack;
    const text = is.string(stack) && str.len(stack as string) > 0 ? stack as string : __errorToString(v);
    header = errorHeader(text, v.name, cls);
    if (str.indexOf(text, "\n    at", 0) < 0) header = cat(cat("[", header), "]");

    // AggregateError.errors is an ordinary field here. Inspect it after cause, as Node does.
    const errors = is.array(objectGetOwn(v, "errors"));
    visible = 0;
    for (let i = 0; i < arr.len(keys); i++) {
      const k = arr.get(keys, i) as string;
      if (str.equals(k, "stack") || (str.equals(k, "name") && str.indexOf(header, v.name, 0) >= 0)
          || (errors && str.equals(k, "errors"))) continue;
      arr.set(keys, visible++, k);
    }
    arr.setLen(keys, visible);
    if (__objHas(v, "cause")) pushStr(keys, "cause");
    if (errors) pushStr(keys, "errors");
    header = indentLines(header, ctx.indentationLvl);
    if (arr.len(keys) === 0) return header;
    multiline = recurseTimes === 0 || strHas(header, 10);
  }
  const n = arr.len(keys);
  const named = str.len(cls) > 0;
  if (str.len(classText) > 0) {
    if (n === 0) return classText;
    if (recurseTimes > ctx.depth) return "[Function]";
    header = classText;
  }
  if (module) {
    if (recurseTimes > ctx.depth) return "[Object: null prototype] [Module]";
    if (n === 0) return cat(header, " {  }");
  }
  if (n === 0 && !promise) return named ? cat(cls, " {}") : "{}";
  if (recurseTimes > ctx.depth) return named ? cat(cat("[", cls), "]") : "[Object]";
  recurseTimes += 1;
  pushSeen(ctx, v);
  ctx.currentDepth = recurseTimes;
  const output = arr.alloc(0) as string[];
  if (promise) {
    ctx.indentationLvl += 2;
    // By the name of the method and not by an import: a program without promises does not link their module.
    const result = (v as { __settled: (this: unknown) => { rejected: boolean; value: unknown } | null }).__settled.call(v);
    pushStr(output, result === null ? "<pending>"
      : cat(result.rejected ? "<rejected> " : "", formatValue(ctx, result.value, recurseTimes)));
    ctx.indentationLvl -= 2;
  }
  for (let i = 0; i < n; i++) {
    const k = arr.get(keys, i) as string;
    ctx.indentationLvl += 2;
    // An object literal's accessor : util.inspect shows the kind, not the value
    const acc = module ? 0 : __objAccessor(v, k);
    const text = module ? moduleMember(ctx, v, keys, i, recurseTimes) : acc === 0 ? formatValue(ctx, __objValue(v, keys, i), recurseTimes) : acc === 1 ? "[Getter]" : acc === 2 ? "[Setter]" : "[Getter/Setter]";
    ctx.indentationLvl -= 2;
    const name = i >= visible ? cat(cat("[", k), "]") : isIdentifierKey(k) ? k
      : isSymbolKey(k) ? cat(cat("Symbol(Symbol.", str.slice(k, 2, str.len(k))), ")") : quoteString(k);
    pushStr(output, cat(cat(name, ": "), text));
  }
  arr.setLen(ctx.seen, arr.len(ctx.seen) - 1);
  const open = str.len(header) > 0 ? cat(header, " {") : "{";
  return reduceToSingleString(ctx, output, open, "}", false, recurseTimes, undefined, v, multiline);
}

function isBelowBreakLength(output: string[], start: number): boolean {
  const n = arr.len(output);
  let totalLength = n + start;
  if (totalLength + n > BREAK_LENGTH) return false;
  for (let i = 0; i < n; i++) {
    totalLength += str.len(arr.get(output, i) as string);
    if (totalLength > BREAK_LENGTH) return false;
  }
  return true;
}

function reduceToSingleString(
  ctx: InspectCtx,
  output: string[],
  braceOpen: string,
  braceClose: string,
  isArray: boolean,
  recurseTimes: number,
  value: unknown[] | undefined,
  self: unknown,
  multiline = false,
): string {
  // `<ref *n>` marks the target of a [Circular *n] reference
  const ci = circularIndex(ctx, self);
  const base = ci === 0 ? "" : cat(cat("<ref *", __numberToString(ci)), ">");
  const prefix = ci === 0 ? "" : cat(base, " ");
  const entries = arr.len(output);
  if (isArray && entries > 6) output = groupArrayElements(ctx, output, value);
  if (!multiline && ctx.currentDepth - recurseTimes < COMPACT && entries === arr.len(output)) {
    const start = arr.len(output) + ctx.indentationLvl + str.len(braceOpen) + str.len(base) + 10;
    if (isBelowBreakLength(output, start)) {
      const joined = __arrayJoin(output, ", ", output.length);
      if (!strHas(joined, 10)) return cat(prefix, cat(cat(cat(cat(braceOpen, " "), joined), " "), braceClose));
    }
  }
  const indentation = cat("\n", spaces(ctx.indentationLvl));
  return cat(prefix, cat(
    cat(cat(cat(braceOpen, indentation), "  "), __arrayJoin(output, cat(cat(",", indentation), "  "), output.length)),
    cat(indentation, braceClose),
  ));
}

function groupArrayElements(ctx: InspectCtx, output: string[], value: unknown[] | undefined): string[] {
  let totalLength = 0;
  let maxLength = 0;
  const outLen = arr.len(output);
  let outputLength = outLen;
  if (MAX_ARRAY_LENGTH < outLen) outputLength--;
  const separatorSpace = 2;
  const dataLen = storageBytes.alloc(outputLength * 8);
  for (let i = 0; i < outputLength; i++) {
    const len = __cellWidth(arr.get(output, i) as string);
    storageBytes.storeF64(dataLen, i * 8, len);
    totalLength += len + separatorSpace;
    if (maxLength < len) maxLength = len;
  }
  const actualMax = maxLength + separatorSpace;
  if (actualMax * 3 + ctx.indentationLvl < BREAK_LENGTH && (totalLength / actualMax > 5 || maxLength <= 6)) {
    const averageBias = f64.sqrt(actualMax - totalLength / outLen);
    let biasedMax = actualMax - 3 - averageBias;
    if (biasedMax < 1) biasedMax = 1;
    let columns = Math$round(f64.sqrt(2.5 * biasedMax * outputLength) / biasedMax);
    const c2 = f64.floor((BREAK_LENGTH - ctx.indentationLvl) / actualMax);
    if (c2 < columns) columns = c2;
    if (COMPACT * 4 < columns) columns = COMPACT * 4;
    if (15 < columns) columns = 15;
    if (columns <= 1) return output;
    const tmp = arr.alloc(0) as string[];
    const maxLineLength = storageBytes.alloc(columns * 8);
    for (let i = 0; i < columns; i++) {
      let lineLength = 0;
      for (let j = i; j < outputLength; j += columns) {
        const d = storageBytes.loadF64(dataLen, j * 8);
        if (d > lineLength) lineLength = d;
      }
      storageBytes.storeF64(maxLineLength, i * 8, lineLength + separatorSpace);
    }
    let padStart = true;
    if (value !== undefined) {
      const vlen = arr.len(value);
      for (let i = 0; i < outLen; i++) {
        if (i >= vlen || !is.number(arr.get(value, i))) {
          padStart = false;
          break;
        }
      }
    }
    for (let i = 0; i < outputLength; i += columns) {
      const max = i + columns < outputLength ? i + columns : outputLength;
      let line = "";
      let j = i;
      for (; j < max - 1; j++) {
        const cell = cat(arr.get(output, j) as string, ", ");
        // The width of the column in characters of this cell
        const padding = storageBytes.loadF64(maxLineLength, (j - i) * 8) + str.len(cell) - storageBytes.loadF64(dataLen, j * 8) - separatorSpace;
        line = cat(line, padStart ? String$padStart(cell, padding, " ") : String$padEnd(cell, padding, " "));
      }
      if (padStart) {
        const padding = storageBytes.loadF64(maxLineLength, (j - i) * 8) - separatorSpace;
        line = cat(line, String$padStart(arr.get(output, j) as string, padding, " "));
      } else {
        line = cat(line, arr.get(output, j) as string);
      }
      pushStr(tmp, line);
    }
    if (MAX_ARRAY_LENGTH < outLen) pushStr(tmp, arr.get(output, outputLength) as string);
    return tmp;
  }
  return output;
}

export function inspectValue(v: unknown, depth: number, showHidden = false): string {
  return formatValue(new InspectCtx(depth, showHidden), v, 0);
}

// %j: JSON.stringify, or '[Circular]' for circular structures (like Node's tryStringify)
function jsonValue(v: unknown): string {
  try {
    const r = stringifyWithGap(v, "");
    return r === undefined ? "undefined" : r;
  } catch (e) {
    if (e instanceof TypeError && str.indexOf(e.message, "Converting circular structure to JSON", 0) === 0) return "[Circular]";
    throw e;
  }
}

// %s inspects an object, except one whose own class or literal says how it converts to a string (Node's hasBuiltInToString)
function inspectsAsString(v: unknown): boolean {
  if (is.string(v) || is.boolean(v) || is.undefined(v) || is.null(v) || is.function(v)) return false;
  if (is.array(v) || is.bigint(v) || meta.stdBrand(v) !== 0 || v instanceof Error) return true;
  return !objectHasProperty(v, "toString") && !objectHasProperty(v, "@\x01toPrimitive");
}

export function __formatLog(args: unknown[]): string {
  const nargs = arr.len(args);
  let a = 0;
  let str_ = "";
  let join = "";
  if (nargs > 0 && is.string(arr.get(args, 0))) {
    const first = arr.get(args, 0) as string;
    if (nargs === 1) return first;
    const flen = str.len(first);
    let lastPos = 0;
    let tempStr = "";
    for (let i = 0; i < flen - 1; i++) {
      if (str.code(first, i) === 37) {
        i++;
        const nextChar = str.code(first, i);
        if (a + 1 !== nargs) {
          let handled = true;
          if (nextChar === 115) {
            a++;
            const t = arr.get(args, a);
            if (is.number(t)) tempStr = formatNumber(t as number);
            else if (inspectsAsString(t)) tempStr = inspectValue(t, 0);
            else tempStr = __rt_toString(t);
          } else if (nextChar === 106) {
            a++;
            tempStr = jsonValue(arr.get(args, a));
          } else if (nextChar === 100) {
            a++;
            const t = arr.get(args, a);
            tempStr = is.bigint(t) ? inspectValue(t, 0) : formatNumber(__toNumber(t));
          } else if (nextChar === 79 || nextChar === 111) {
            a++;
            tempStr = nextChar === 111 ? inspectValue(arr.get(args, a), 4, true) : inspectValue(arr.get(args, a), MAX_DEPTH);
          } else if (nextChar === 105) {
            a++;
            const t = arr.get(args, a);
            tempStr = is.bigint(t) ? inspectValue(t, 0) : formatNumber(parseInt(__rt_toString(t)));
          } else if (nextChar === 102) {
            a++;
            tempStr = formatNumber(parseFloat(__rt_toString(arr.get(args, a))));
          } else if (nextChar === 99) {
            a++;
            tempStr = "";
          } else if (nextChar === 37) {
            str_ = cat(str_, str.slice(first, lastPos, i));
            lastPos = i + 1;
            handled = false;
          } else {
            handled = false;
          }
          if (handled) {
            if (lastPos !== i - 1) str_ = cat(str_, str.slice(first, lastPos, i - 1));
            str_ = cat(str_, tempStr);
            lastPos = i + 1;
          }
        } else if (nextChar === 37) {
          str_ = cat(str_, str.slice(first, lastPos, i));
          lastPos = i + 1;
        }
      }
    }
    if (lastPos !== 0) {
      a++;
      join = " ";
      if (lastPos < flen) str_ = cat(str_, str.slice(first, lastPos, flen));
    }
  }
  return joinRest(args, a, str_, join);
}

// args[a..] appended to str: strings as they are, other values inspected, separated by spaces
function joinRest(args: unknown[], from: number, prefix: string, sep: string): string {
  const nargs = arr.len(args);
  let str = prefix;
  let join = sep;
  for (let a = from; a < nargs; a++) {
    const v = arr.get(args, a);
    str = cat(str, join);
    str = cat(str, is.string(v) ? (v as string) : inspectValue(v, MAX_DEPTH));
    join = " ";
  }
  return str;
}

export function Console$log(...args: unknown[]): void {
  log(0, __formatLog(args));
}

export function Console$error(...args: unknown[]): void {
  log(1, __formatLog(args));
}

// console.warn writes to stderr like console.error (Node)
export function Console$warn(...args: unknown[]): void {
  log(1, __formatLog(args));
}

// console.info and console.debug write to stdout like console.log (Node); only the inspector tells them apart
export function Console$info(...args: unknown[]): void {
  log(0, __formatLog(args));
}

export function Console$debug(...args: unknown[]): void {
  log(0, __formatLog(args));
}

// console.assert: nothing when the condition holds, otherwise a console.warn that starts with "Assertion failed" (Node)
export function Console$assert(...args: unknown[]): void {
  if (args[0]) return;
  const first = args[1];
  if (is.string(first)) Console$warn(cat("Assertion failed: ", first as string), ...args.slice(2));
  else Console$warn("Assertion failed", ...args.slice(1));
}

// console.dir(item, { depth? }): item as an inspected value (a string with its quotes), never as a format
export function Console$dir(...args: unknown[]): void {
  const options = args[1];
  const depth = is.undefined(options) || is.null(options) ? undefined : (options as { depth?: unknown }).depth;
  log(0, inspectValue(args[0], is.undefined(depth) ? MAX_DEPTH : is.null(depth) ? Infinity : __toNumber(depth)));
}

// console.trace writes what Node writes without the stack frames: lith has no stack traces 
export function Console$trace(...args: unknown[]): void {
  const text = __formatLog(args);
  log(1, str.len(text) === 0 ? "Trace" : cat("Trace: ", text));
}

export {
  Console$assert as __lib_console$assert,
  Console$debug as __lib_console$debug,
  Console$dir as __lib_console$dir,
  Console$error as __lib_console$error,
  Console$info as __lib_console$info,
  Console$trace as __lib_console$trace,
  Console$warn as __lib_console$warn,
  Console$log as __lib_console$log,
};

// First-class console values use the same methods as calls through the global.
class ConsoleNamespace {
  log(...args: unknown[]): void { Console$log(...args); }
  error(...args: unknown[]): void { Console$error(...args); }
  warn(...args: unknown[]): void { Console$warn(...args); }
  info(...args: unknown[]): void { Console$info(...args); }
  debug(...args: unknown[]): void { Console$debug(...args); }
  assert(condition?: unknown, ...args: unknown[]): void { Console$assert(condition, ...args); }
  dir(item?: unknown, options?: unknown): void { Console$dir(item, options); }
  trace(...args: unknown[]): void { Console$trace(...args); }
}
export const __lib_console = new ConsoleNamespace();
