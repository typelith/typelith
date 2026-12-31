import {
  TK_CALL, TK_SPREAD, HK_ARRAY_LIT, HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_OBJECT_LIT, HK_OBJ_PROP, HK_UNARY, NO_NODE, TK_TYPE_ASSERT, UOP_NEG,
  type LocalTypeId, type NodeId, type ExprId, type TirReader, type TypeQueries,
} from "@typelith/compiler/macro-sdk";

export class Unsupported extends Error {}

/** A call of lith:serde: the format, for all but `codec` the value, then the options. */
export function callOf(r: TirReader, node: NodeId, op: string): { type: LocalTypeId; format: ExprId; value: ExprId; options: ExprId | undefined } {
  const site = r.at(node, TK_CALL), args = r.readCallArgs(site), required = op === "codec" ? 1 : 2;
  if (args.some(a => r.is(a, TK_SPREAD))) throw new Unsupported("spread arguments");
  if (args.length < required || args.length > required + 1) throw new Unsupported("unexpected argument count");
  const value = op === "codec" ? NO_NODE as unknown as ExprId : args[1]!;
  return { type: r.readCallTypeArgs(site)[0] ?? r.typeOf(op === "encode" ? value : node), format: args[0]!, value, options: args[required] };
}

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

export function optionsOf(r: TirReader, types: TypeQueries, node: NodeId = NO_NODE) {
  function unwrap(x: NodeId): NodeId {
    while (x && r.is(x, TK_TYPE_ASSERT)) x = r.readTypeAssert(x as ExprId);
    return x;
  }
  function object(x: NodeId = NO_NODE) {
    const m = new Map<string, NodeId>();
    if (!x) return m;
    x = unwrap(x);
    if (!r.is(x, HK_OBJECT_LIT)) throw new Unsupported("CodecOptions requires static object literals");
    for (const p of r.readObjectProps(x as ExprId)) {
      if (!r.is(p, HK_OBJ_PROP)) throw new Unsupported("expected static property");
      const { key: name, value } = r.readObjProp(p);
      m.set(name, unwrap(value));
    }
    return m;
  }
  function text(x: NodeId): string {
    if (!r.is(x, HK_LIT_STR)) throw new Unsupported("expected static string");
    return r.readStr(r.at(x, HK_LIT_STR));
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
    if (!r.is(list, HK_ARRAY_LIT)) throw new Unsupported("expected static skip array");
    for (const x of r.readArrayElems(list as ExprId)) skip.add(text(x));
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
    if (r.is(x, HK_ARRAY_LIT)) {
      let data = "";
      for (const item of r.readArrayElems(x as ExprId)) data += key(constant(item));
      return "a" + key(data);
    }
    if (r.is(x, HK_OBJECT_LIT)) {
      let data = "";
      for (const [name, value] of object(x)) data += key(name) + key(constant(value));
      return "o" + key(data);
    }
    if (r.is(x, HK_UNARY) && r.readUnary(x as ExprId).op === UOP_NEG) return "-" + constant(r.readUnary(x as ExprId).operand);
    const v = r.is(x, HK_LIT_NUM) ? r.readNum(r.at(x, HK_LIT_NUM)) : r.is(x, HK_LIT_BOOL) ? r.readBool(r.at(x, HK_LIT_BOOL))
      : r.is(x, HK_LIT_BIGINT) ? r.readBigInt(r.at(x, HK_LIT_BIGINT)) : r.is(x, HK_LIT_NULL) ? null : text(x);
    // String(-0) is "0": a folded negative zero must not share a specialization with +0.
    return r.kindOf(x) + key(typeof v === "number" && Object.is(v, -0) ? "-0" : String(v));
  }
  for (const k of [...defaults.keys()].sort()) pieces.push("d" + key(k) + key(constant(defaults.get(k)!)));
  for (const k of [...codecs.keys()].sort()) {
    const pair = codecs.get(k)!;
    if (!pair.has("fromWire")) throw new Unsupported("with requires fromWire");
    for (const method of ["fromWire", "toWire"]) {
      const fn = pair.get(method);
      if (!fn) continue;
      const free = r.capturedBy(fn);
      if (free !== undefined) throw new Unsupported(`with.${k}.${method} captures ${free}; the converter is specialized as a module-level function, so use module-scope state`);
      const identity = String(r.posOf(fn)); // each function is written at one place of the module
      pieces.push("w" + key(k) + method + key(types.keyOf(r.typeOf(fn))) + key(identity));
    }
  }
  // The canonical key itself, not a digest: the names of generated functions contain it.
  return { key: pieces.join(""), unknown, defaults, skip, codecs,
    wire: (name: string) => names.get(name) ?? rename(name, all) };
}
