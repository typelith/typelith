// One wire level at a time. Standalone plans include all selection data. The native emitter
// defers queries that can intern interface bodies or reject a later arm until it reaches them.
import {
  MACH_F32, MACH_I32, TY_MACHINE, MEM_METHOD, MEM_OPTIONAL, TUP_REQ, TUP_REST, TY_ARRAY, TY_BIGINT, TY_CLASS, TY_FUNC, TY_IFACE, TY_LIT, TY_NULL, TY_NUMBER, TY_OBJECT, TY_TPARAM, TY_TUPLE,
  TY_UNDEFINED, TY_UNION, TY_UNKNOWN, type LocalTypeId as Ty, type ObjectMember, type TypeQueries,
} from "@typelith/compiler/macro-sdk";
import { type optionsOf, Unsupported } from "./options.ts";
import { jsonDiscriminant, jsonKind } from "./union.ts";

type Options = ReturnType<typeof optionsOf>;
export type Literal = string | number | boolean;
type Group = { kind: string; arms: Ty[] };
/** How wide a number is declared to be; `checked`: not every value of its kind fits. */
export interface Width { readonly kind: "float" | "signed" | "unsigned"; readonly bits: 32 | 64 | undefined; readonly checked: boolean }
const DOUBLE: Width = { kind: "float", bits: 64, checked: false }, ANY_SIZE: Width = { kind: "signed", bits: undefined, checked: false };

/** The library classes with a form of their own on the wire. */
const BUILTINS: ReadonlySet<string> = new Set(["URL", "Uint8Array", "Map", "Set", "Temporal.Instant", "Temporal.ZonedDateTime", "Temporal.PlainDate", "Temporal.PlainTime",
  "Temporal.PlainDateTime", "Temporal.PlainYearMonth", "Temporal.PlainMonthDay", "Temporal.Duration"]);

// A later field or tuple element must not preempt an earlier child or cursor diagnostic.
export function checkPlan(error: string | undefined) {
  if (error !== undefined) throw new Unsupported(error);
}

export function createSerdePlanner(t: TypeQueries, any: Ty, timing: "complete" | "deferred" = "complete") {
  const defer = timing === "deferred";
  const tags = new Map([["null", 1], ["boolean", 2], ["number", 3], ["bigint", 4], ["string", 5], ["array", 7], ["object", 8]]);
  const raw = (id: Ty) => t.getType(t.unaliased(id));
  const entry = (id: Ty) => t.structureOf(id);
  const member = (id: Ty, name: string) => t.getPropertiesOf(id).find(m => m.name === name)?.type;
  function callable(ty: Ty) {
    const row = raw(ty);
    return row?.tag === TY_FUNC ? row : undefined;
  }
  function requireFormat(ty: Ty, key: string) {
    if (raw(ty)?.tag !== TY_CLASS) throw new Unsupported("expected concrete format class, got " + key);
  }
  const generic = (ty: Ty) => entry(ty)?.tag === TY_UNKNOWN || entry(ty)?.tag === TY_TPARAM;
  function staticObject(ty: Ty, count: number, nameAt: (i: number) => string | undefined): boolean {
    const obj = entry(ty);
    if (obj?.tag !== TY_OBJECT || obj.stringIndex || obj.numberIndex || obj.members.length !== count) return false;
    for (let i = 0; i < obj.members.length; i++) {
      const m = obj.members[i]!;
      if (m.name !== nameAt(i) ||
          m.flags & (MEM_METHOD | MEM_OPTIONAL) || m.name === "toJSON" || /^[0-9]+$/.test(m.name)) return false;
      const kind = jsonKind(entry, m.type);
      if (kind !== "string" && kind !== "number" && kind !== "boolean" && kind !== "null") return false;
    }
    return true;
  }
  const optional = (id: Ty): boolean => t.allowsUndefined(id);
  function builtin(ty: Ty, global: boolean) {
    const b = raw(ty);
    if (global || (b?.tag !== TY_CLASS && b?.tag !== TY_IFACE)) return "";
    const name = t.libraryName(t.canonicalDef(b.def));
    return name !== undefined && BUILTINS.has(name) ? name : "";
  }
  function typeArg(ty: Ty, index: number) {
    const b = raw(ty);
    if (b?.tag !== TY_CLASS && b?.tag !== TY_IFACE) throw new Unsupported("expected nominal type");
    return b.typeArgs[index] ?? any;
  }
  /** The types of lith:scalar have a width; `number` is a double and `bigint` has any size. */
  function widthOf(ty: Ty, kind: "number" | "bigint"): Width {
    const wide = t.wideInteger(ty), row = raw(ty);
    if (wide !== undefined) return { kind: wide === "i64" ? "signed" : "unsigned", bits: 64, checked: true };
    if (row?.tag !== TY_MACHINE) return kind === "bigint" ? ANY_SIZE : DOUBLE;
    return row.machine === MACH_F32 ? { kind: "float", bits: 32, checked: true } : { kind: row.machine === MACH_I32 ? "signed" : "unsigned", bits: 32, checked: true };
  }
  // JSON-like formats only have string keys: Map<number, V> would have to
  // coerce keys silently, so only string or string-literal-union keys pass.
  function mapKey(ty: Ty) {
    const key = typeArg(ty, 0);
    const k = entry(key);
    const strings = (id: Ty) => jsonKind(entry, id) === "string";
    if (key === any || !(k?.tag === TY_UNION ? k.members.length > 0 && k.members.every(strings) : strings(key))) throw new Unsupported("Map key type must be string or a string literal union");
    const keys = literals(k?.tag === TY_UNION ? k.members : [key]) as string[] | undefined;
    return { tag: "map", key, keys, value: typeArg(ty, 1) } as const;
  }
  function literals(arms: readonly Ty[]) {
    const values: Literal[] = [];
    for (const m of arms) {
      const x = entry(m);
      if (x?.tag !== TY_LIT || !["string", "number", "boolean"].includes(typeof x.lit.value)) return undefined;
      values.push(x.lit.value);
    }
    return values;
  }
  // The branch is known only by the value on the wire, so a converted one could be written and not read back.
  function unconvertedDiscriminant(opts: Options, field: string | undefined) {
    if (field !== undefined && opts.codecs.has(field)) throw new Unsupported(`with.${field}: the field selects the union branch and cannot have a converter`);
  }
  function wireName(opts: Options, name: string) {
    try { return { wire: opts.wire(name), error: undefined }; }
    catch (err) {
      if (!defer || !(err instanceof Unsupported)) throw err;
      return { wire: "", error: err.message };
    }
  }
  function readDiscriminant({ kind, arms }: Group, opts: Options, global = false) {
    const plan = jsonDiscriminant(entry, arms);
    unconvertedDiscriminant(opts, plan?.field);
    if (!plan && kind !== "object" && (global || kind !== "array")) throw new Unsupported("ambiguous union: multiple branches match JSON " + kind);
    if (!plan && kind !== "array") throw new Unsupported("object union needs a required discriminant with distinct literal values in every branch");
    if (!plan) return undefined;
    const name = plan.field === undefined ? { wire: undefined, error: undefined } : wireName(opts, plan.field);
    return { ...plan, ...name };
  }
  function writeDiscriminant(arms: Ty[], opts: Options) {
    const plan = jsonDiscriminant(entry, arms);
    if (!plan?.field) throw new Unsupported("ambiguous wire union");
    unconvertedDiscriminant(opts, plan.field);
    return { field: plan.field, values: plan.values };
  }
  function elementTags(arms: Ty[]) {
    const elemTags = arms.map(m => {
      const am = entry(m);
      const ek = am?.tag === TY_ARRAY ? jsonKind(entry, am.elem) : undefined;
      return ek ? tags.get(ek) ?? 0 : 0;
    });
    if (elemTags.some((tc, i) => tc === 0 || elemTags.indexOf(tc) !== i)) throw new Unsupported("ambiguous wire union");
    return elemTags;
  }
  function fieldsOf(members: readonly ObjectMember<Ty>[], opts: Options, writing: boolean, global: boolean, discriminant?: string) {
    const used = new Set<string>();
    let layoutError: string | undefined;
    const fields = members.map(({ name, flags, type }) => {
      const opt = (flags & MEM_OPTIONAL) !== 0;
      const allow = opt || optional(type);
      const skip = opts.skip.has(name);
      const skipError = skip && !allow ? "skip requires optional field " + name : undefined;
      if (writing) checkPlan(skipError);
      const defaulted = !writing && !skip && !!opts.defaults.get(name);
      const codec = opts.codecs.get(name);
      const converted = !skip && !!codec?.get(writing ? "toWire" : "fromWire");
      const { wire, error: nameError } = wireName(opts, name);
      layoutError ??= nameError;
      const duplicate = used.has(wire);
      if (!writing || !skip) used.add(wire);
      const writeError = nameError ?? (duplicate ? "duplicate wire key " + wire : codec && !converted ? "missing toWire for " + name : undefined);
      // A missing key leaves x?: T without a property. For x: T | undefined, a codec of lith:serde makes the property the type asks for; the global parser (`global`) makes none, as in JavaScript.
      return { name, type, wire, skip, defaulted, converted, required: !allow && !defaulted, omit: writing ? allow : (global ? allow : opt) && !defaulted,
        expected: !writing && !defer ? expected(type) : undefined, selected: name === discriminant, error: writing ? writeError : skipError };
    });
    const names = members.map(m => m.name);
    const reserved = writing ? [...new Set([...names, ...fields.map(f => f.wire)])] : names.filter(k => !used.has(k));
    if (!writing && used.size !== names.length) layoutError ??= "duplicate wire key";
    const active = writing ? fields.filter(f => !f.skip) : fields;
    if (!defer) {
      checkPlan(layoutError);
      for (const f of active) checkPlan(f.error);
    }
    return { fields: active, reserved, count: names.length, layoutError };
  }
  function converterTypes(ty: Ty, method: string, field: Ty) {
    const sig = callable(ty)?.signatures[0];
    if (method === "toWire") return { wire: sig?.returnType ?? field, result: sig?.returnType ?? field };
    const wire = sig?.params[0]?.type;
    if (!sig || !wire) throw new Unsupported("fromWire requires a typed first parameter");
    return { wire, result: sig.returnType };
  }
  const expected = (type: Ty) => jsonKind(entry, type) ?? "value";
  const typedIndex = (index: Ty | undefined) => index !== undefined && entry(index)?.tag !== TY_UNKNOWN;

  function basePlan(ty: Ty, opts: Options, writing: boolean, global: boolean, discriminant?: string) {
    const a = entry(ty);
    const special = builtin(ty, global);
    const kind = writing ? jsonKind(entry, ty) : undefined;
    switch (special) {
      case "Uint8Array": return { tag: "bytes" } as const;
      case "URL": return { tag: "url" } as const;
      case "Set": return { tag: "set", element: typeArg(ty, 0) } as const;
      case "Map": return mapKey(ty);
      case "": break;
      default: {
        const value = raw(ty);
        if (!writing && value?.tag !== TY_CLASS) throw new Unsupported("Temporal requires a static from(string) factory");
        return { tag: "temporal", factory: special, def: value?.tag === TY_CLASS ? t.canonicalDef(value.def) : undefined } as const;
      }
    }
    switch (a?.tag) {
      case TY_UNKNOWN: return { tag: "any" } as const;
      case TY_ARRAY: return { tag: "array", element: a.elem, numeric: !writing && entry(a.elem)?.tag === TY_NUMBER } as const;
      case TY_TUPLE: return { tag: "tuple", elements: a.elements.map(el => {
        const error = el.kind !== TUP_REST ? undefined : writing ? "rest tuple" : "rest tuples are outside the JSON model";
        if (!defer) checkPlan(error);
        return { type: el.type, required: el.kind === TUP_REQ, error };
      }) } as const;
      case TY_OBJECT: {
        if (!writing && (a.callSignatures.length || a.constructSignatures.length || a.numberIndex ||
            a.members.some(m => m.sym !== 0 || (m.flags & MEM_METHOD) !== 0))) throw new Unsupported("callable, symbol or numeric index member");
        const index = a.stringIndex?.valueType;
        if (index !== undefined && !a.members.length) return { tag: "dict", value: index, maySkip: writing && optional(index) } as const;
        const layout = fieldsOf(a.members, opts, writing, global, discriminant);
        const unknown = index !== undefined ? "index" : writing && global ? "ignore" : opts.unknown;
        return { tag: "object", ...layout, index, unknown, typedIndex: !writing && !defer ? typedIndex(index) : undefined,
          maySkip: writing && index !== undefined && optional(index),
          dynamic: index !== undefined || layout.fields.some(f => f.omit) } as const;
      }
      case TY_UNION: {
        const arms = a.members.filter(m => entry(m)?.tag !== TY_UNDEFINED);
        const nonNull = arms.filter(m => entry(m)?.tag !== TY_NULL);
        const hasNull = nonNull.length < arms.length, undef = arms.length !== a.members.length;
        if (writing ? arms.length === 1 || (hasNull && nonNull.length === 1)
          : !global && nonNull.length === 1 && (builtin(nonNull[0]!, global) !== "" || entry(nonNull[0]!)?.tag === TY_BIGINT)) {
          return { tag: "nullable", inner: nonNull[0] ?? arms[0]!, null: hasNull && arms.length > 1, undef } as const;
        }
        const byKind = new Map<string, Ty[]>();
        for (const m of arms) {
          const k = jsonKind(entry, m) ?? (writing && !global && entry(m)?.tag === TY_BIGINT ? "bigint" : undefined);
          if (!k || !tags.has(k)) {
            if (!writing) throw new Unsupported("unsupported union member");
            return { tag: "error", undef, literal: undefined, error: "ambiguous wire union" } as const;
          }
          const group = byKind.get(k);
          if (group) group.push(m);
          else byKind.set(k, [m]);
        }
        return { tag: "union", byKind, undef } as const;
      }
    }
    const scalar = a?.tag === TY_BIGINT && (writing || !global) ? "bigint" : writing ? kind : jsonKind(entry, ty);
    const literal = a?.tag === TY_LIT ? a.lit.value : undefined;
    if (scalar === "string" || scalar === "boolean" || scalar === "number" || scalar === "null" || scalar === "bigint")
      return { tag: "scalar", kind: scalar, literal, width: scalar === "number" || scalar === "bigint" ? widthOf(ty, scalar) : undefined } as const;
    if (!writing) throw new Unsupported("target type cannot be represented by JSON (type tag " + a?.tag + ")");
    return { tag: "error", undef: false, literal, error: "unsupported wire type " + t.keyOf(ty) } as const;
  }
  function readPlan(ty: Ty, opts: Options, global = false) {
    const p = basePlan(ty, opts, false, global);
    if (p.tag === "error") throw new Unsupported(p.error);
    if (p.tag !== "union") return p;
    const { byKind } = p;
    const groups = [...byKind].map(([kind, arms]) => ({ kind, arms, code: tags.get(kind)!,
      discriminant: !defer && arms.length > 1 ? readDiscriminant({ kind, arms }, opts, global) : undefined }));
    return { tag: "union", groups, expected: [...byKind.keys()].join(" | "), numbers: byKind.has("number") } as const;
  }
  function writePlan(ty: Ty, opts: Options, discriminant?: string, global = false) {
    const p = basePlan(ty, opts, true, global, discriminant);
    if (!defer && p.tag === "error") throw new Unsupported(p.error);
    if (p.tag !== "union") return p;
    const { byKind } = p;
    const groups: (Group & {
      code: number; literals: Literal[] | undefined; direct: boolean;
      elementTags: number[] | undefined; discriminant: ReturnType<typeof writeDiscriminant> | undefined;
    })[] = [];
    for (const [kind, code] of tags) {
      const arms = byKind.get(kind);
      if (!arms) continue;
      const scalar = kind !== "array" && kind !== "object";
      const checked = kind === "boolean" || kind === "number" || kind === "string";
      // The single-kind path guards even an empty literal list for null/bigint.
      const lits: Literal[] | undefined = checked ? literals(arms) : scalar && byKind.size === 1 ? [] : undefined;
      groups.push({ kind, code, arms, literals: lits, direct: scalar && byKind.size === 1,
        elementTags: !defer && kind === "array" && arms.length > 1 ? elementTags(arms) : undefined,
        discriminant: !defer && kind === "object" && arms.length > 1 ? writeDiscriminant(arms, opts) : undefined });
    }
    return { tag: "union", groups, undef: p.undef } as const;
  }
  return { member, callable, requireFormat, generic, staticObject, readPlan, writePlan, readDiscriminant, writeDiscriminant,
    elementTags, expected, typedIndex, converterTypes };
}

export type SerdePlanner = ReturnType<typeof createSerdePlanner>;
