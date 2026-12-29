import { asDefRef, asNodeId, asStrId, NO_NODE, type NodeId } from "../../../../hir/ids.ts";
import { readLitBigInt, readLitBool, readLitNum, readLitStr, readSliceAt, readSliceLen } from "../../../../hir/tree/ops.ts";
import { HK_ARRAY_LIT, HK_LIT_BIGINT, HK_UNARY, UOP_NEG, TK_ARROW_FN, TK_FN_EXPR, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_OBJECT_LIT, HK_OBJ_PROP, TK_TYPE_ASSERT } from "../../../../hir/schema.ts";
import type { WorkSeg } from "../../../../hir/tree/segment.ts";
import { captured } from "./serde-free-vars.ts";

export class Unsupported extends Error {}

function words(name: string): string[] {
  return name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[-_ ]+/).filter(w => w.length > 0).map(w => w.toLowerCase());
}
function rename(name: string, convention: string): string {
  if (!convention) return name;
  const parts = words(name), lead = /^_*/.exec(name)![0];
  switch (convention) {
    case "snake_case": return lead + parts.join("_");
    case "SCREAMING_SNAKE_CASE": return lead + parts.join("_").toUpperCase();
    case "kebab-case": return lead + parts.join("-");
    case "camelCase": case "PascalCase":
      return lead + parts.map((p, i) => i === 0 && convention === "camelCase" ? p : p.charAt(0).toUpperCase() + p.slice(1)).join("");
    default: throw new Unsupported("invalid renameAll");
  }
}

export function optionsOf(w: WorkSeg, node: NodeId = NO_NODE) {
  function unwrap(x: NodeId): NodeId {
    while (x && w.is(x, TK_TYPE_ASSERT)) x = asNodeId(w.slotA(x));
    return x;
  }
  function object(x: NodeId = NO_NODE) {
    const m = new Map<string, NodeId>();
    if (!x) return m;
    x = unwrap(x);
    if (!w.is(x, HK_OBJECT_LIT)) throw new Unsupported("CodecOptions requires static object literals");
    for (let i = 0; i < readSliceLen(w, x); i++) {
      const p = readSliceAt(w, x, i);
      if (!w.is(p, HK_OBJ_PROP)) throw new Unsupported("expected static property");
      m.set(w.strings.get(asStrId(w.slotB(p))), unwrap(asNodeId(w.slotA(p))));
    }
    return m;
  }
  function text(x: NodeId): string {
    if (!w.is(x, HK_LIT_STR)) throw new Unsupported("expected static string");
    return readLitStr(w, x);
  }
  const opts = object(node);
  const all = opts.has("renameAll") ? text(opts.get("renameAll")!) : "";
  const unknown = opts.has("unknownFields") ? text(opts.get("unknownFields")!) : "preserve";
  if (!["preserve", "ignore", "deny"].includes(unknown)) throw new Unsupported("invalid unknownFields");
  const names = new Map<string, string>();
  for (const [k, x] of object(opts.get("rename"))) names.set(k, text(x));
  const skip = new Set<string>();
  const list = opts.get("skip");
  if (list) {
    if (!w.is(list, HK_ARRAY_LIT)) throw new Unsupported("expected static skip array");
    for (let i = 0; i < readSliceLen(w, list); i++) skip.add(text(readSliceAt(w, list, i)));
  }
  const defaults = object(opts.get("defaults"));
  const codecs = new Map<string, Map<string, NodeId>>();
  for (const [k, x] of object(opts.get("with"))) codecs.set(k, object(x));
  const key = (x: string) => x.length + ":" + x;
  const pieces = [key(all), key(unknown)];
  for (const k of [...names.keys()].sort()) pieces.push("r" + key(k) + key(names.get(k)!));
  for (const k of [...skip].sort()) pieces.push("s" + key(k));
  function constant(x: NodeId): string {
    x = unwrap(x);
    if (w.is(x, HK_ARRAY_LIT)) {
      let data = "";
      for (let i = 0; i < readSliceLen(w, x); i++) data += key(constant(readSliceAt(w, x, i)));
      return "a" + key(data);
    }
    if (w.is(x, HK_OBJECT_LIT)) {
      let data = "";
      for (const [name, value] of object(x)) data += key(name) + key(constant(value));
      return "o" + key(data);
    }
    if (w.is(x, HK_UNARY) && w.slotB(x) === UOP_NEG) return "-" + constant(asNodeId(w.slotA(x)));
    const v = w.is(x, HK_LIT_NUM) ? readLitNum(w, x) : w.is(x, HK_LIT_BOOL) ? readLitBool(w, x)
      : w.is(x, HK_LIT_BIGINT) ? readLitBigInt(w, x) : w.is(x, HK_LIT_NULL) ? null : text(x);
    // String(-0) is "0": a folded negative zero must not share a specialization with +0.
    return w.kindOf(x) + key(typeof v === "number" && Object.is(v, -0) ? "-0" : String(v));
  }
  for (const k of [...defaults.keys()].sort()) pieces.push("d" + key(k) + key(constant(defaults.get(k)!)));
  for (const k of [...codecs.keys()].sort()) {
    const pair = codecs.get(k)!;
    if (!pair.has("fromWire")) throw new Unsupported("with requires fromWire");
    for (const method of ["fromWire", "toWire"]) {
      const fn = pair.get(method);
      if (!fn) continue;
      const free = captured(w, fn);
      if (free !== undefined) throw new Unsupported(`with.${k}.${method} captures ${free}; the converter is specialized as a module-level function, so use module-scope state`);
      const decl = w.is(fn, TK_ARROW_FN) || w.is(fn, TK_FN_EXPR) ? w.slotA(fn) : 0;
      const identity = decl ? w.resolveDefKey(asDefRef(decl)) : String(w.posOf(fn));
      pieces.push("w" + key(k) + method + key(w.types.canonKeyOf(w.typeOf(fn))) + key(identity));
    }
  }
  // The canonical options key itself, not a digest of it: the generated helper names hash it together with the type and
  // format and check that hash for collisions (t2-serde.ts `named`).
  return { key: pieces.join(""), unknown, defaults, skip, codecs,
    wire: (name: string) => names.get(name) ?? rename(name, all) };
}
