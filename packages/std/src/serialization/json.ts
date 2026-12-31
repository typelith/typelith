// JSON.stringify / JSON.parse (packages/std/lib.d.ts `JSON`).
//
// JSON.stringify follows SerializeJSONProperty for every value kind the subset has:
// `toJSON(key)` methods (class methods and object-literal members, read through a
// structural view: core's dispatch yields the method's closure, called with `this` = the
// object), a replacer function (called with `this` = the holder: the containing object /
// array, or a wrapper object {"": value} at the top level) or a replacer array (property
// list), and `space`. A top-level undefined / function (after toJSON and the replacer)
// yields undefined. Own properties come from reflection (object.ts).
//
// JSON.parse uses the runtime Tape: same grammar, same SyntaxError messages and
// positions (Node 26), same key order of the resulting objects. It produces arrays,
// primitives and plain objects. A `reviver` is applied bottom-up as in InternalizeJSONProperty
// (`this` = the holder, which the reviver may change); deviations: a reviver returning undefined for an array element
// leaves undefined (arrays have no holes), and the third `context` argument ({ source }) is
// not passed.

import { parse, stringify } from "../../macros/serde.js" with { type: "macro" };
import { const as abi } from "lith:internal:core";
import { arr, is, str } from "lith:internal:core";
import { atCaller } from "../lith/macro.js";
import { DynamicWriter, isAbsent } from "../lith/serde-dynamic.js";
import { JsonStringWriter } from "../lith/serde-json.js";
import { SyntaxError, TypeError } from "../values/errors.js";
import { __isPrimitive, __isTypedArray, __typedElementGet } from "../values/core.js";
import { __numberToString, __toIntegerOrInfinity } from "../numbers/numconv.js";
import {
  ObjectCtor$keys, __newObject, __objClassName, __objGet, __objKeys, __objSet, __rt_deleteProperty, typedLength,
} from "../values/object.js";
import { __canonicalIndex } from "../values/util.js";
import { objectGetInstanceProperty, objectGetOwn, jsonParse, tableNew, tableHas, tableSet } from "lith:internal:runtime";

// ---- JSON.stringify ----------------------------------------------------------------------

type PropertyReader = (o: unknown, key: string) => unknown;
type JsonCallback = (this: unknown, key: string, value: unknown) => unknown;
type ToJsonView = { toJSON: unknown };

function ctorName(o: unknown): string {
  if (is.array(o)) return "Array";
  const c = __objClassName(o);
  return str.len(c) === 0 ? "Object" : c;
}

function keyText(key: string, isIndex: boolean): string {
  return isIndex ? "index " + key : "property '" + key + "'";
}

/** The walk of ECMAScript: with a replacer, one field at a time, and only JSON values. */
class Stringify extends DynamicWriter {
  private readonly read: PropertyReader;
  private replacer: JsonCallback | null = null;
  /** The property list of a replacer array; null: all own enumerable properties. */
  private names: string[] | null = null;
  constructor(out: JsonStringWriter, read: PropertyReader) {
    super(out, false);
    this.read = read;
  }
  callWith(replacer: JsonCallback): void {
    this.replacer = replacer;
    this.replaces = true;
  }
  only(names: string[]): void { this.names = names; }

  // Steps 1-3 of SerializeJSONProperty: toJSON(key), then the replacer function.
  override replaced(holder: unknown, key: string, v: unknown): unknown {
    if (!__isPrimitive(v)) {
      const f = is.array(v) ? objectGetOwn(v, "toJSON") : (v as ToJsonView).toJSON;
      if (is.function(f)) v = (f as (this: unknown, key: string) => unknown).call(v, key);
    }
    return this.replacer === null ? v : this.replacer.call(holder, key, v);
  }
  protected override namesOf(v: unknown): readonly string[] { return this.names ?? __objKeys(v); }
  protected override member(v: unknown, key: string): unknown { return this.read(v, key); }
  protected override special(v: unknown): boolean {
    if (is.bigint(v)) throw new TypeError("Do not know how to serialize a BigInt");
    return false;
  }
  protected override cycle(v: unknown, key: string, isIndex: boolean): never {
    const line = (i: number): string => "\n    |     " + keyText(this.keys[i]!, this.indexes[i]!) + " -> object with constructor '" + ctorName(this.open[i]) + "'";
    const size = this.open.length, start = this.open.indexOf(v);
    let text = "Converting circular structure to JSON\n    --> starting at object with constructor '" + ctorName(this.open[start]) + "'";
    const prefixEnd = start + 3 < size ? start + 3 : size;
    for (let i = start + 1; i < prefixEnd; i++) text += line(i);
    if (size > prefixEnd + 1) text += "\n    |     ...";
    for (let i = prefixEnd > size - 1 ? prefixEnd : size - 1; i < size; i++) text += line(i);
    throw new TypeError(text + "\n    --- " + keyText(key, isIndex) + " closes the circle");
  }
}

function gapOf(space: unknown): string {
  if (is.number(space)) {
    let n = __toIntegerOrInfinity(space as number);
    if (n > 10) n = 10;
    let g = "";
    for (let i = 0; i < n; i++) g = str.concat(g, " ");
    return g;
  }
  if (is.string(space)) {
    const s = space as string;
    return str.len(s) <= 10 ? s : str.slice(s, 0, 10);
  }
  return "";
}

function run(walk: Stringify, out: JsonStringWriter, value: unknown, holder: unknown): string | undefined {
  const v = walk.replaced(holder, "", value);
  if (isAbsent(v)) return undefined;
  walk.write(v, "", false);
  return out.finish();
}

// JSON.stringify(value, null, gap); undefined for undefined / functions.
export function stringifyWithGap(value: unknown, gap: string): string | undefined {
  const out = new JsonStringWriter(true, gap);
  // Console %j only visits own keys and need not retain arbitrary instance methods.
  return run(new Stringify(out, __objGet), out, value, undefined);
}

export function JSON$stringify<T = unknown>(
  value: unknown,
  replacer?: JsonCallback | (string | number)[] | null,
  space?: number | string,
): string | undefined {
  if (atCaller) return stringify(value, replacer, space);
  const out = new JsonStringWriter(true, gapOf(space));
  // Property lists may select inherited getters; TypedArray canonical indices read elements directly.
  const walk = new Stringify(out, (o, k) => {
    if (__isTypedArray(o)) {
      const idx = __canonicalIndex(k);
      if (idx >= 0) return idx < typedLength(o) ? __typedElementGet(o, idx) : undefined;
    }
    return objectGetInstanceProperty(o, k);
  });
  if (is.function(replacer)) {
    walk.callWith(replacer as JsonCallback);
    return run(walk, out, value, holderOf(value));
  }
  if (is.array(replacer)) {
    // The property list: string and number elements as strings, first occurrence of each (SerializeJSONProperty
    // step 4.b). The seen-set is the runtime's set table (what Set wraps), used directly so that JSON.stringify
    // does not link the Set class; the dedupe stays linear.
    const src = replacer as unknown[];
    const list = arr.alloc(0) as string[];
    const seen = tableNew(abi.TABLE_KIND_SET);
    const n = arr.len(src);
    for (let i = 0; i < n; i++) {
      const e = arr.get(src, i);
      let item = "";
      if (is.string(e)) item = e as string;
      else if (is.number(e)) item = __numberToString(e as number);
      else continue;
      if (tableHas(seen, item)) continue;
      tableSet(seen, item, undefined);
      arr.push(list, item);
    }
    walk.only(list);
  }
  return run(walk, out, value, undefined);
}

// ---- JSON.parse --------------------------------------------------------------------------

// The holder object `{ "": value }` the reviver / replacer is first called with.
function holderOf(value: unknown): Record<string, unknown> {
  const h = __newObject();
  __objSet(h, "", value);
  return h;
}

export function JSON$parse<T = unknown>(text: string, reviver?: JsonCallback): unknown {
  if (atCaller) return parse<T>(text, reviver);
  const out: unknown[] = arr.alloc(0);
  const error = jsonParse(text, out);
  if (is.string(error)) throw new SyntaxError(error as string);
  const v = arr.get(out, 0);
  if (!is.function(reviver)) return v;
  return internalize(holderOf(v), "", v, reviver as JsonCallback);
}

// InternalizeJSONProperty(holder, name, reviver) with val = holder[name]: the reviver sees
// children first; undefined results delete object properties (and leave undefined in arrays).
function internalize(
  holder: unknown,
  name: string,
  val: unknown,
  reviver: JsonCallback,
): unknown {
  if (is.array(val)) {
    const a = val as unknown[];
    const n = arr.len(a);
    for (let i = 0; i < n; i++) {
      const current = i < arr.len(a) ? arr.get(a, i) : undefined;
      const next = internalize(a, __numberToString(i), current, reviver);
      // A callback can truncate the holder. Only a defined result recreates the index.
      if (i >= arr.len(a)) {
        if (is.undefined(next)) continue;
        arr.setLen(a, i + 1);
      }
      arr.set(a, i, next);
    }
  } else if (!__isPrimitive(val) && !is.function(val)) {
    // the keys as they are before the children are revived (EnumerableOwnProperties), each read when it is reached
    for (const k of ObjectCtor$keys(val)) {
      const nv = internalize(val, k, __objGet(val, k), reviver);
      if (is.undefined(nv)) __rt_deleteProperty(val, k);
      else __objSet(val, k, nv);
    }
  }
  return reviver.call(holder, name, val);
}

export {
  JSON$parse as __lib_JSON$parse,
  JSON$stringify as __lib_JSON$stringify,
};
