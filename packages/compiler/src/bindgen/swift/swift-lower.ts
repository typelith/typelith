// Project Swift interfaces into wire types and handles. Only swift-emit.ts
// consumes the native spellings, labels, availability and call effects in the IR.
import { IrError, isMapKey, reservedDeclaration, LEASE_MEMBERS, Unsupported, projection, skipUnsupported, type Projection, type IrType, ScopeNamer } from "../ir.ts";
import { implement, mutable, SYNTHETIC } from "./swift-implement.ts";
import { printSwiftType, type SAttr, type SDecl, type SInterface, type SParam, type SRequirement, type SType } from "./swift-syntax.ts";

export type ApplePlatform = "ios" | "macos";
const AVAILABILITY_NAME: Readonly<Record<ApplePlatform, string>> = { ios: "iOS", macos: "macOS" };

/** A Swift standard / Foundation type with a fixed wire form: its IR type and the Swift conversions swift-emit.ts writes. */
export interface Builtin {
  readonly ir: IrType;
  /** Swift expression: the wire value of the Swift value `v`. */
  readonly toWire: (v: string) => string;
  /** Swift expression: the Swift value of the wire value `v` (may `try`). */
  readonly fromWire: (v: string) => string;
}
const same = (v: string): string => v;
/** Keyed by the qualified name; a synthesized interface's unqualified `Data` etc. resolve here after the module's own types. */
export const BUILTINS: Readonly<Record<string, Builtin>> = {
  "Swift.Bool": { ir: "bool", toWire: same, fromWire: same },
  "Swift.Int": { ir: "i64", toWire: v => `Int64(${v})`, fromWire: v => `Int(${v})` },
  "Swift.Int8": { ir: "i8", toWire: same, fromWire: same },
  "Swift.Int16": { ir: "i16", toWire: same, fromWire: same },
  "Swift.Int32": { ir: "i32", toWire: same, fromWire: same },
  "Swift.Int64": { ir: "i64", toWire: same, fromWire: same },
  "Swift.UInt": { ir: "u64", toWire: v => `UInt64(${v})`, fromWire: v => `UInt(${v})` },
  "Swift.UInt8": { ir: "u8", toWire: same, fromWire: same },
  "Swift.UInt16": { ir: "u16", toWire: same, fromWire: same },
  "Swift.UInt32": { ir: "u32", toWire: same, fromWire: same },
  "Swift.UInt64": { ir: "u64", toWire: same, fromWire: same },
  "Swift.Float": { ir: "f32", toWire: same, fromWire: same },
  "Swift.Double": { ir: "f64", toWire: same, fromWire: same },
  "Swift.String": { ir: "string", toWire: same, fromWire: same },
  "Foundation.Data": { ir: "attachment", toWire: same, fromWire: same },
  "Foundation.Date": { ir: "f64", toWire: v => `${v}.timeIntervalSince1970`, fromWire: v => `Foundation.Date(timeIntervalSince1970: ${v})` },
  "Foundation.TimeInterval": { ir: "f64", toWire: same, fromWire: same },
  "Foundation.URL": { ir: "string", toWire: v => `${v}.absoluteString`, fromWire: v => `try LithBindgen.url(${v})` },
  "Foundation.UUID": { ir: "string", toWire: v => `${v}.uuidString`, fromWire: v => `try LithBindgen.uuid(${v})` },
  "Foundation.Decimal": { ir: "string", toWire: v => `LithBindgen.decimalString(${v})`, fromWire: v => `try LithBindgen.decimal(${v})` },
  "CoreGraphics.CGFloat": { ir: "f64", toWire: v => `Double(${v})`, fromWire: v => `CoreGraphics.CGFloat(${v})` },
  "Foundation.NSString": { ir: "string", toWire: v => `${v} as Swift.String`, fromWire: v => `${v} as Foundation.NSString` },
};
/** Foundation classes a framework hands out and takes back: handles with no members of their own. */
const OPAQUE = new Set(["Foundation.NSPredicate"]);
/** Protocols whose conforming values are strings at the call (Contacts' keys to fetch). */
const STRING_PROTOCOL = /(^|\.)CNKeyDescriptor$/;
const BARE = new Map(Object.keys(BUILTINS).map(k => [k.slice(k.indexOf(".") + 1), k] as const));
const VOID_NAMES = new Set(["Void", "Swift.Void"]);
const STREAMS = new Map<string, string>(["AsyncStream", "AsyncThrowingStream"].flatMap((k): [string, string][] => [[k, k], [`_Concurrency.${k}`, k]]));

/** The builtin a canonical Swift spelling names (swift-emit.ts reads a `native.swift` back through this). */
export function builtinOf(t: SType): Builtin | undefined { return t.k === "named" && t.args.length === 0 ? BUILTINS[t.name] : undefined; }

export type Lowered = Projection;

/** A lowered declaration as the JSON the lowering builds (before parseIr). */
interface LooseDecl {
  readonly kind: string;
  readonly name: string;
  readonly native: Readonly<Record<string, unknown>>;
  readonly fields?: ReadonlyArray<{ readonly type: IrType }>;
  readonly cases?: ReadonlyArray<{ readonly fields: ReadonlyArray<{ readonly type: IrType }> }>;
  methods?: ReadonlyArray<{ readonly static?: boolean; readonly native: Readonly<Record<string, unknown>> }>;
}

/** A type declaration of the module with its extensions merged in. */
interface TypeInfo {
  readonly path: readonly string[];
  readonly decl: Extract<SDecl, { k: "type" }>;
  /** The attributes of the declarations / extensions around it (`@available`, `@MainActor`). */
  readonly context: readonly SAttr[];
  /** Members with the attributes of the declaration (or extension) that holds them. */
  readonly members: Array<{ readonly d: SDecl; readonly context: readonly SAttr[] }>;
  readonly aliases: Map<string, SType>;
  /** What the declaration and its extensions say it conforms to. */
  readonly conforms: SType[];
  /** Of a protocol: the members its extensions implement, which every conforming type has. */
  readonly defaults: Array<{ readonly d: SDecl; readonly context: readonly SAttr[] }>;
}

/** The Swift spelling recorded for a value that is a sequence of bytes on the native side only (a digest): out, never in. */
export const BYTE_SEQUENCE = "Lith.ByteSequence";

/** Hashable / Encodable / Mirror witnesses: not API a projection calls. */
const IGNORED_WITNESSES = new Set(["hashValue", "hash", "encode", "customMirror"]);
const CAP = (s: string): string => s[0]!.toUpperCase() + s.slice(1);
const irName = ScopeNamer.safe;
function declarationName(raw: string): string {
  const name = irName(raw);
  return reservedDeclaration(name) ? name + "_" : name;
}

interface Avail { readonly unavailable: boolean; readonly version: string | undefined }

class Lowerer {
  readonly module: string;
  readonly platform: ApplePlatform;
  readonly owners = new Map<string, string>(); // top-level type or alias → declaring module
  readonly types = new Map<string, TypeInfo>(); // key: path joined by "."
  readonly topAliases = new Map<string, SType>();
  readonly decls: unknown[] = [];
  readonly skipped: string[] = [];
  /** Lowered (or failed) type declarations by IR name: the IR decl's name, or the reason it cannot be projected. */
  readonly done = new Map<string, string | Unsupported>();

  readonly policies = new Map<string, string>();
  /** Protocol name → the class that implements it, and the Swift source of each synthetic class. */
  readonly implemented = new Map<string, string>();
  readonly sources = new Map<string, string>();
  constructor(module: string, platform: ApplePlatform) { this.module = module; this.platform = platform; }

  index(decls: readonly SDecl[], scope: readonly string[], context: readonly SAttr[]): void {
    for (const d of decls) {
      if (d.k === "type" && d.kind !== "extension") {
        const path = [...scope, d.name];
        const key = path.join(".");
        // The importer can repeat a nominal declaration through several submodules. Only extensions add members.
        if (this.types.has(key)) continue;
        const info: TypeInfo = { path, decl: d, context, members: [], aliases: new Map(), defaults: [], conforms: [...d.inherits] };
        this.types.set(key, info);
        for (const m of d.members) info.members.push({ d: m, context: [...context, ...d.attrs] });
        this.index(d.members, path, [...context, ...d.attrs]);
      } else if (d.k === "typealias" && d.generics.length === 0) {
        if (scope.length === 0) this.topAliases.set(d.name, d.type);
        else this.types.get(scope.join("."))?.aliases.set(d.name, d.type);
      }
    }
  }
  extensions(decls: readonly SDecl[]): void {
    for (const d of decls) {
      if (d.k !== "type" || d.kind !== "extension") continue;
      const path = this.ownPath(d.name.split("."));
      const info = path === undefined ? undefined : this.types.get(path.join("."));
      if (info === undefined) { this.skipped.push(`extension ${d.name}: not a type of ${this.module}`); continue; }
      const extended = d.members.map(m => ({ d: m, context: [...info.decl.attrs, ...d.attrs] }));
      info.members.push(...extended);
      info.conforms.push(...d.inherits);
      if (info.decl.kind === "protocol")
        info.defaults.push(...extended.filter(m => (m.d.k === "func" || m.d.k === "var") && !m.d.modifiers.includes("internal")));
      this.index(d.members, info.path, [...info.decl.attrs, ...d.attrs]);
    }
  }
  qualified(parts: readonly string[]): boolean {
    if (parts.length < 2) return false;
    return parts[0] === (this.owners.get(parts[1]!) ?? this.module);
  }
  /** `StoreKit.Product` / `Product` → ["Product"] when the module declares it. */
  ownPath(parts: readonly string[]): string[] | undefined {
    const rest = this.qualified(parts) ? parts.slice(1) : parts;
    return rest.length > 0 && this.types.has(rest.join(".")) ? [...rest] : undefined;
  }

  avail(attrs: readonly SAttr[]): Avail {
    const want = AVAILABILITY_NAME[this.platform];
    let version: string | undefined;
    let unavailable = false;
    for (const a of attrs) {
      if (a.name !== "available") continue;
      const items = a.args.split(",").map(x => x.trim().split(/\s+/));
      const first = items[0] ?? [];
      if (first[0] === want && first.length === 1) {
        if (items.some(x => x[0] === "unavailable")) unavailable = true;
        const intro = items.find(x => x[0] === "introduced");
        if (intro?.[2] !== undefined) version = intro[2];
        continue;
      }
      for (const it of items) if (it[0] === want && it.length === 2) version = it[1];
    }
    return { unavailable, version };
  }
  isMain(attrs: readonly SAttr[], modifiers: readonly string[], context: readonly SAttr[]): boolean {
    if (modifiers.includes("nonisolated")) return false;
    const main = (xs: readonly SAttr[]): boolean => xs.some(a => a.name === "MainActor" || a.name === "UIActor");
    return main(attrs) || main(context);
  }

  /** The type `t` (written in `scope`, with generic parameters `subst`) as { IR type, canonical Swift spelling }. */
  type(t: SType, scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } {
    switch (t.k) {
      case "opt": {
        const of = this.type(t.of, scope, subst, at);
        if (typeof of.ir !== "string" && "opt" in of.ir) throw new Unsupported("an optional of an optional");
        return { ir: { opt: of.ir }, swift: { k: "opt", of: of.swift } };
      }
      case "array": { const of = this.type(t.of, scope, subst, at); return { ir: { array: of.ir }, swift: { k: "array", of: of.swift } }; }
      case "dict": {
        const key = this.type(t.key, scope, subst, at);
        if (!isMapKey(key.ir)) throw new Unsupported(`dictionary key ${printSwiftType(t.key)} has no wire form`);
        const value = this.type(t.value, scope, subst, at);
        return { ir: { map: [key.ir, value.ir] }, swift: { k: "dict", key: key.swift, value: value.swift } };
      }
      case "tuple":
        if (t.items.length === 0) return { ir: "void", swift: { k: "named", name: "Swift.Void", args: [] } };
        throw new Unsupported("a tuple type");
      case "some": case "any": {
        const by = t.of.k === "named" ? this.implemented.get(t.of.name.slice(t.of.name.lastIndexOf(".") + 1)) : undefined;
        if (by !== undefined) return this.named({ k: "named", name: by, args: [] }, [], subst, at);
        if (t.of.k === "named" && STRING_PROTOCOL.test(t.of.name)) return { ir: "string", swift: { k: "named", name: "Foundation.NSString", args: [] } };
        const coll = this.collectionElement(t.of, scope, subst, at);
        if (coll !== undefined && t.k === "some") return coll;
        throw new Unsupported(`an existential / opaque type (${printSwiftType(t)})`);
      }
      case "compose": throw new Unsupported(`a protocol composition (${printSwiftType(t)})`);
      case "fn": throw new Unsupported("a function type outside a parameter");
      case "special": throw new Unsupported(`${t.what}`);
      case "named": return this.named(t, scope, subst, at);
    }
  }
  /** `Collection<T>` / `Sequence<T>` (the Swift standard protocols) → an array of T. */
  collectionElement(t: SType, scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } | undefined {
    if (t.k !== "named" || t.args.length !== 1) return undefined;
    const n = t.name.split(".");
    const bare = n.length === 2 && n[0] === "Swift" ? n[1] : n.length === 1 ? n[0] : undefined;
    if (bare !== "Collection" && bare !== "Sequence") return undefined;
    const of = this.type(t.args[0]!, scope, subst, at);
    return { ir: { array: of.ir }, swift: { k: "array", of: of.swift } };
  }
  named(t: Extract<SType, { k: "named" }>, scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } {
    if (VOID_NAMES.has(t.name)) return { ir: "void", swift: { k: "named", name: "Swift.Void", args: [] } };
    const parts = t.name.split(".");
    if (parts.length === 1 && subst.has(t.name)) return subst.get(t.name)!;
    if (parts.length === 2 && parts[0] === "Self") {
      const alias = this.types.get(scope.join("."))?.aliases.get(parts[1]!);
      if (alias !== undefined) return this.type(alias, scope, subst, at);
    }
    // the module's own types: a module-qualified path, or innermost scope first, then outward
    if (this.qualified(parts)) {
      const info = this.types.get(parts.slice(1).join("."));
      if (info !== undefined) return this.ref(info, t.args, scope, subst, at);
      const outer = parts.slice(1, -1).join(".");
      const alias = t.args.length === 0 ? (outer === "" ? this.topAliases : this.types.get(outer)?.aliases)?.get(parts.at(-1)!) : undefined;
      if (alias !== undefined) return this.type(alias, parts.slice(1, -1), subst, at);
    } else if (parts[0] !== "Swift" && parts[0] !== "Foundation" && parts[0] !== "CoreGraphics") {
      for (let n = scope.length; n >= 0; n--) {
        const info = this.types.get([...scope.slice(0, n), ...parts].join("."));
        if (info !== undefined) return this.ref(info, t.args, scope, subst, at);
        const aliases = n === 0 ? this.topAliases : this.types.get(scope.slice(0, n).join("."))?.aliases;
        const alias = parts.length === 1 && t.args.length === 0 ? aliases?.get(parts[0]!) : undefined;
        if (alias !== undefined) return this.type(alias, scope.slice(0, n), subst, at);
      }
    }
    if (parts.length === 2 && parts[0] === "Swift" && parts[1] === "Set" || t.name === "Set") {
      if (t.args.length !== 1) throw new Unsupported("Set without one element type");
      const of = this.type(t.args[0]!, scope, subst, at);
      return { ir: { array: of.ir }, swift: { k: "named", name: "Swift.Set", args: [of.swift] } };
    }
    const stream = STREAMS.get(t.name);
    if (stream !== undefined) return this.stream(stream, t, scope, subst, at);
    const qualified = BUILTINS[t.name] !== undefined ? t.name : parts.length === 1 ? BARE.get(t.name) : undefined;
    if (qualified !== undefined && t.args.length === 0) return { ir: BUILTINS[qualified]!.ir, swift: { k: "named", name: qualified, args: [] } };
    if (OPAQUE.has(t.name) && t.args.length === 0) {
      const short = declarationName(parts.at(-1)!);
      if (!this.done.has(short)) {
        this.done.set(short, short);
        this.decls.push({ kind: "class", name: short, methods: [], requires: { frameworks: [this.module] }, native: { swift: t.name, shape: "object" } });
      }
      return { ir: { ref: short }, swift: t };
    }
    throw new Unsupported(`type ${t.name} has no wire form`);
  }

  /** A reference to one of the module's type declarations (instantiating a generic one with `args`). */
  ref(info: TypeInfo, args: readonly SType[], scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } {
    const d = info.decl;
    if (d.kind === "struct" && this.protocols(info).some(p => this.isByteSequence(p)))
      return { ir: "bytes", swift: { k: "named", name: BYTE_SEQUENCE, args: [] } };
    if (d.generics.length !== args.length) throw new Unsupported(`${info.path.join(".")} takes ${d.generics.length} generic argument(s)`);
    // each enclosing generic type contributes its arguments: from the reference for the type itself, from the generic
    // parameters in scope for the types around it (`VerificationResult<Transaction>.VerificationError`)
    const inner = new Map<string, { ir: IrType; swift: SType }>();
    // a synthetic class lives in the glue, not in the module
    const segs: string[] = this.sources.has(info.path[0]!) ? [] : [this.owners.get(info.path[0]!) ?? this.module];
    const nameParts: string[] = [];
    for (let i = 0; i < info.path.length; i++) {
      const own = i === info.path.length - 1;
      const gens = own ? d.generics : this.types.get(info.path.slice(0, i + 1).join("."))!.decl.generics;
      const actual = own ? args.map(a => this.type(a, scope, subst, at)) : gens.map(g => {
        const v = subst.get(g.name);
        if (v === undefined) throw new Unsupported(`${info.path.join(".")} is nested in generic ${info.path.slice(0, i + 1).join(".")} without its arguments`);
        return v;
      });
      gens.forEach((g, j) => inner.set(g.name, actual[j]!));
      segs.push(info.path[i]! + (actual.length === 0 ? "" : `<${actual.map(a => printSwiftType(a.swift)).join(", ")}>`));
      nameParts.push(info.path[i]!, ...actual.map(a => irSuffix(a.swift)));
    }
    const name = declarationName(nameParts.join("_"));
    const swift: SType = { k: "named", name: segs.join("."), args: [] };
    if (!this.done.has(name)) {
      this.done.set(name, name);
      try {
        this.lowerType(info, name, swift, inner);
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        this.done.set(name, e);
        this.skipped.push(`${printSwiftType(swift)}: ${e.message}`);
      }
    }
    const state = this.done.get(name)!;
    if (state instanceof Unsupported) throw new Unsupported(`${printSwiftType(swift)} is not projected (${state.message})`);
    return { ir: { ref: name }, swift };
  }

  member(m: { d: SDecl; context: readonly SAttr[] }): Avail { return this.avail([...m.context, ...m.d.attrs]); }

  lowerType(info: TypeInfo, name: string, swift: SType, subst: ReadonlyMap<string, { ir: IrType; swift: SType }>): void {
    const d = info.decl;
    const where = printSwiftType(swift);
    const typeAvail = this.avail([...info.context, ...d.attrs]);
    if (typeAvail.unavailable) throw new Unsupported(`unavailable on ${AVAILABILITY_NAME[this.platform]}`);
    const source = this.sources.get(d.name);
    const declNative = { swift: where, ...(source === undefined ? {} : { source }),
      ...(typeAvail.version === undefined ? {} : { available: `${AVAILABILITY_NAME[this.platform]} ${typeAvail.version}` }) };
    const scope = info.path;
    if (d.kind === "protocol") throw new Unsupported("a protocol (no concrete type to call)");
    if (d.inherits.some(i => i.k === "named" && (i.name === "_Concurrency.AsyncSequence" || i.name === "AsyncSequence"))) {
      this.cursor(name, declNative, this.sequenceElement(info, subst, where));
      return;
    }
    if (d.kind === "enum" && info.members.some(m => m.d.k === "case")) {
      const cases: unknown[] = [];
      for (const m of info.members) {
        if (m.d.k !== "case") continue;
        const cav = this.member(m);
        if (cav.unavailable) throw new Unsupported(`a case is unavailable on ${AVAILABILITY_NAME[this.platform]} (the tag order would differ)`);
        for (const el of m.d.elements) {
          const fields = el.params.map((p, i) => {
            const ft = this.type(p.type, scope, subst, `${where}.${el.name}`);
            const fname = p.label === "_" ? `_${i}` : p.label === "kind" ? "kind_" : irName(p.label);
            return { name: fname, type: ft.ir, native: { swift: printSwiftType(ft.swift), label: p.label } };
          });
          cases.push({ name: irName(el.name), fields, native: { swift: el.name,
            ...(cav.version === undefined ? {} : { available: `${AVAILABILITY_NAME[this.platform]} ${cav.version}` }) } });
        }
      }
      // computed properties and methods: functions of the value (`Enum_member(self, …)`), the value rebuilt natively
      const methods = this.members(info, info.members, name, swift, subst, "enum");
      this.decls.push({ kind: "enum", name, cases, ...(methods.length === 0 ? {} : { methods }), native: { ...declNative, shape: "enum" } });
      return;
    }
    const instance = (m: SDecl): boolean => !m.modifiers.includes("static") && !m.modifiers.includes("class");
    // The importer can omit the RawRepresentable getter. Only an unambiguous witness gives us its type.
    if (d.kind === "struct" && info.conforms.some(t => t.k === "named" && (t.name === "Swift.RawRepresentable" || t.name === "RawRepresentable")) &&
        !info.members.some(m => m.d.k === "var" && instance(m.d) && m.d.name === "rawValue")) {
      const witnesses = info.members.filter(m => m.d.k === "init" && !m.d.async && !m.d.throws && m.d.generics.length === 0 &&
        m.d.params.length === 1 && m.d.params[0]!.label === "rawValue" && !this.member(m).unavailable);
      const witness = witnesses[0];
      if (witnesses.length === 1 && witness?.d.k === "init") {
        info.members.push({ context: witness.context, d: { k: "var", name: "rawValue", type: witness.d.params[0]!.type,
          attrs: witness.d.attrs, modifiers: [], stored: true, settable: false, accessorAsync: false, accessorThrows: false } });
      }
    }
    const stored = info.members.filter(m => m.d.k === "var" && instance(m.d) && m.d.stored && !this.member(m).unavailable);
    const methods = info.members.filter(m => m.d.k === "func" && instance(m.d) && !IGNORED_WITNESSES.has(m.d.name));
    // a record carries every field at once: with one newer than the struct it is a handle, each getter checked by itself
    const later = stored.some(m => newer(this.member(m).version, typeAvail.version));
    if (d.kind === "struct" && stored.length > 0 && methods.length === 0 && !later) {
      const fields = stored.map(m => {
        const v = m.d as Extract<SDecl, { k: "var" }>;
        const ft = this.type(v.type, scope, subst, `${where}.${v.name}`);
        return { name: irName(v.name), type: ft.ir, native: { swift: printSwiftType(ft.swift), label: v.name } };
      });
      // the memberwise init by both label and type
      const shapeOf = (xs: ReadonlyArray<readonly [string, SType]>): string => xs.map(([label, type]) => `${label}:${printSwiftType(type)}`).join(",");
      const wanted = shapeOf(stored.map(m => { const v = m.d as Extract<SDecl, { k: "var" }>; return [v.name, v.type] as const; }));
      const init = info.members.some(m => m.d.k === "init" && !m.d.failable && !m.d.throws && !m.d.async &&
        shapeOf(m.d.params.map(p => [p.label, p.type] as const)) === wanted);
      this.decls.push({ kind: "struct", name, fields, native: { ...declNative, shape: "struct", memberwise: init } });
      for (const m of info.members) {
        if (m.d.k === "var") { if (!instance(m.d) || !m.d.stored) this.skipped.push(`${where}.${m.d.name}: a computed or static property of a value struct (only stored properties are projected)`); }
        else if (m.d.k !== "init" && m.d.k !== "type" && m.d.k !== "typealias") this.skipped.push(`${where}.${memberName(m.d)}: a member of a value struct (projected as its stored properties)`);
      }
      return;
    }
    // a handle: classes, actors, structs with behaviour, caseless enums (namespaces)
    const shape = d.kind === "struct" ? "box" : d.kind === "enum" ? "namespace" : "object";
    const all = [...info.members];
    if (d.kind === "class") {
      // Swift inherits a superclass's initializers only past classes that declare no designated one of their own
      const designates = (c: TypeInfo): boolean => c.members.some(m => m.d.k === "init" && !m.d.modifiers.includes("convenience"));
      let inits = !designates(info);
      for (const sup of this.superclasses(info)) {
        for (const m of sup.members) if (m.d.k !== "init" || inits) all.push(m);
        inits &&= !designates(sup);
      }
    }
    for (const p of this.protocols(info)) all.push(...p.defaults);
    subst = new Map([...subst, ["Self", { ir: { ref: name }, swift }]]);
    this.decls.push({ kind: "class", name, methods: this.members(info, all, name, swift, subst, shape), requires: { frameworks: [this.module] },
      native: { ...declNative, shape } });
  }

  /**
   * The projected methods of a type's members (properties → getter / setter methods): of a handle (`shape` object / box /
   * namespace), or of a value enum ("enum": an instance member takes the value as self and mutates nothing).
   */
  members(info: TypeInfo, all: ReadonlyArray<{ d: SDecl; context: readonly SAttr[] }>, name: string, swift: SType,
    subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, shape: string): unknown[] {
    const d = info.decl;
    const where = printSwiftType(swift);
    const scope = info.path;
    const instance = (m: SDecl): boolean => !m.modifiers.includes("static") && !m.modifiers.includes("class");
    const methodsOut: Array<{ json: Record<string, unknown>; base: string; labels: string[] }> = [];
    const seen = new Map<string, string>();
    const fnMembers = all.map(m => m.d).filter(d => d.k === "func" || d.k === "init");
    // A call with no contextual result type cannot select either overload.
    const results = new Map<string, string | null>();
    const signature = (f: Extract<SDecl, { k: "func" }>): string =>
      `${instance(f)} ${f.async} ${memberName(f)}(${f.params.map(p => printSwiftType(p.type)).join(",")})`;
    for (const f of fnMembers) if (f.k === "func") {
      const key = signature(f), ret = printSwiftType(f.result);
      results.set(key, results.has(key) && results.get(key) !== ret ? null : ret);
    }
    // `class var authorization` beside a deprecated instance one (CBManager): the one that needs no object is the one kept
    const typeVars = new Set(all.flatMap(m => m.d.k === "var" && !instance(m.d) ? [m.d.name] : []));
    for (const m of all) {
      const md = m.d;
      if (md.k === "var" && instance(md) && typeVars.has(md.name)) { this.skipped.push(`${where}.${md.name}: the type has a property of this name, which is the one projected`); continue; }
      const at = `${where}.${memberName(md)}`;
      if (md.k === "type" || md.k === "typealias" || md.k === "case") continue;
      if (md.k === "skipped") { this.skipped.push(`${at}: ${md.what}`); continue; }
      if ((md.k === "func" || md.k === "var") && IGNORED_WITNESSES.has(md.name)) continue;
      if (md.k === "func" && results.get(signature(md)) === null) {
        this.skipped.push(`${at}: overloaded by return type (${printSwiftType(md.result)})`);
        continue;
      }
      const key = md.k === "var" ? `var ${md.name}` : `${memberName(md)}`;
      const shaped = md.k === "func" ? signature(md) : md.k === "init" ? md.params.map(p => printSwiftType(p.type)).join(",") : String(instance(md));
      const first = seen.get(key);
      if (first !== undefined) {
        // the same shape is an override or a default (the type's own comes first); another one is an overload
        if (first !== shaped) this.skipped.push(`${at}: an overload by parameter type or static (only the first declared is projected)`);
        continue;
      }
      seen.set(key, shaped);
      const av = this.member(m);
      if (av.unavailable) { this.skipped.push(`${at}: unavailable on ${AVAILABILITY_NAME[this.platform]}`); continue; }
      if (shape === "namespace" && instance(md)) continue;
      const value = shape === "enum" && instance(md); // self is the enum value, rebuilt natively: a change to it is lost
      const available = av.version === undefined ? {} : { available: `${AVAILABILITY_NAME[this.platform]} ${av.version}` };
      const main = this.isMain(md.attrs, md.modifiers, m.context);
      // an actor's own members are isolated: every call from outside awaits
      const isolated = d.kind === "actor" && instance(md) && !md.modifiers.includes("nonisolated");
      try {
        if (md.k === "func" || md.k === "init") {
          const twin = md.k === "func" ? asyncTwin(md, fnMembers) : undefined;
          if (twin !== undefined) { this.skipped.push(`${at}: a completion handler (the async form ${twin} is projected)`); continue; }
          if (value && md.modifiers.includes("mutating")) throw new Unsupported("a mutating method of a value enum (the change would not reach TypeScript)");
          const gsubst = this.genericParams(md.generics, md.where, scope, subst, at);
          // an NSErrorPointer at the end of a call becomes what it throws
          const last = md.params[md.params.length - 1];
          const errorOut = last?.type.k === "named" && /^(Foundation\.)?NSErrorPointer$/.test(last.type.name) ? last.label : undefined;
          const params = this.params(errorOut === undefined ? md.params : md.params.slice(0, -1), scope, gsubst, at);
          if (params.some(p => (p as { native: { swift: string } }).native.swift.includes(BYTE_SEQUENCE)))
            throw new Unsupported("a digest as a parameter (it cannot be rebuilt from its bytes)");
          if (md.k === "func" && inputOnly(md.result)) throw new Unsupported(`an existential result (${printSwiftType(md.result)}), which is only taken as a parameter`);
          const ret = md.k === "init"
            ? { ir: md.failable ? { opt: { ref: name } } : { ref: name }, swift: md.failable ? { k: "opt" as const, of: swift } : swift }
            : this.type(md.result, scope, gsubst, at);
          const base = md.k === "init" ? "init" : md.name;
          methodsOut.push({ base, labels: md.params.map(p => p.label), json: {
            name: "", params, returns: ret.ir, ...(main ? { thread: "main" } : {}), ...(md.async || isolated ? { async: true } : {}),
            ...(md.k === "init" || !instance(md) ? { static: true } : {}), requires: { frameworks: [this.module] },
            native: { swift: md.k === "init" ? "init" : md.name, member: md.k === "init" ? "init" : "func", throws: md.throws, await: md.async || isolated,
              mutating: md.modifiers.includes("mutating"), returns: printSwiftType(ret.swift), ...(errorOut === undefined ? {} : { errorOut }), ...available },
          } });
        } else if (md.k === "var") {
          if (inputOnly(md.type)) throw new Unsupported(`an existential property (${printSwiftType(md.type)}), which is only taken as a parameter`);
          const vt = this.type(md.type, scope, subst, at);
          // a delegate property takes the synthetic class; what it holds is not necessarily one of those
          const delegate = printSwiftType(vt.swift).includes(SYNTHETIC);
          const isStatic = !instance(md);
          const common = { ...(main ? { thread: "main" } : {}), ...(isStatic ? { static: true } : {}), requires: { frameworks: [this.module] } };
          if (!delegate) methodsOut.push({ base: md.name, labels: [], json: { name: "", params: [], returns: vt.ir, ...common, ...(md.accessorAsync || isolated ? { async: true } : {}),
            native: { swift: md.name, member: "get", throws: md.accessorThrows, await: md.accessorAsync || isolated, returns: printSwiftType(vt.swift), ...available } } });
          if (md.settable && value) this.skipped.push(`${at}: the setter of a value enum (the change would not reach TypeScript)`);
          else if (md.settable && isolated) this.skipped.push(`${at}: the setter of an actor's property (Swift assigns it only inside the actor)`);
          else if (md.settable) methodsOut.push({ base: "set" + CAP(md.name), labels: [], json: { name: "",
            params: [{ name: "value", type: vt.ir, native: { swift: printSwiftType(vt.swift), label: "_" } }], ...common, ...(isolated ? { async: true } : {}),
            native: { swift: md.name, member: "set", throws: false, await: isolated, returns: "Swift.Void", ...available } } });
        }
      } catch (e) {
        skipUnsupported(this.skipped, at, e);
      }
    }
    return names(methodsOut, where, this.skipped);
  }

  /** The Element of an AsyncSequence type of the module: its `Element` typealias, else what its iterator's next() yields. */
  sequenceElement(info: TypeInfo, subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } {
    const alias = info.aliases.get("Element");
    if (alias !== undefined) return this.type(alias, info.path, subst, at);
    const make = info.members.map(m => m.d).find(m => m.k === "func" && m.name === "makeAsyncIterator" && m.params.length === 0);
    const result = make?.k === "func" ? make.result : undefined;
    const it = result?.k === "named" ? this.lookup(result.name.split("."), info.path) : undefined;
    const next = it?.members.map(m => m.d).find(m => m.k === "func" && m.name === "next" && m.params.length === 0);
    if (next?.k === "func" && next.result.k === "opt") return this.type(next.result.of, it!.path, subst, at);
    throw new Unsupported("an AsyncSequence without an Element typealias or an iterator whose next() this module declares");
  }
  /** A type declaration of the module named `parts` where `scope` is (innermost scope first, then outward). */
  lookup(parts: readonly string[], scope: readonly string[]): TypeInfo | undefined {
    if (this.qualified(parts)) return this.types.get(parts.slice(1).join("."));
    for (let n = scope.length; n >= 0; n--) {
      const info = this.types.get([...scope.slice(0, n), ...parts].join("."));
      if (info !== undefined) return info;
    }
    return undefined;
  }
  /** A pull cursor: a handle on the sequence's iterator whose one method, next(), yields T? (undefined at the end). */
  cursor(name: string, declNative: Record<string, string>, element: { ir: IrType; swift: SType }): void {
    if (typeof element.ir !== "string" && "opt" in element.ir) throw new Unsupported("an AsyncSequence of optionals (next() could not tell an element from the end)");
    const returns: SType = { k: "opt", of: element.swift };
    this.decls.push({ kind: "class", name, cursor: true, methods: [{ name: "next", params: [], returns: { opt: element.ir }, async: true,
      requires: { frameworks: [this.module] }, native: { swift: "next", member: "func", throws: true, await: true, mutating: false, returns: printSwiftType(returns) } }],
      requires: { frameworks: [this.module] }, native: { ...declNative, shape: "cursor" } });
  }
  /** `AsyncStream<T>` / `AsyncThrowingStream<T, E>` (the standard library's streams): a cursor instantiated per element type. */
  stream(kind: string, t: Extract<SType, { k: "named" }>, scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): { ir: IrType; swift: SType } {
    const want = kind === "AsyncStream" ? 1 : 2;
    if (t.args.length !== want) throw new Unsupported(`${kind} takes ${want} generic argument(s)`);
    const element = this.type(t.args[0]!, scope, subst, at);
    const swift: SType = { k: "named", name: `_Concurrency.${kind}`, args: [element.swift, ...t.args.slice(1)] };
    const name = declarationName(`${kind}_${irSuffix(element.swift)}`);
    if (!this.done.has(name)) {
      this.done.set(name, name);
      try {
        this.cursor(name, { swift: printSwiftType(swift) }, element);
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        this.done.set(name, e);
        this.skipped.push(`${printSwiftType(swift)}: ${e.message}`);
      }
    }
    const state = this.done.get(name)!;
    if (state instanceof Unsupported) throw new Unsupported(`${printSwiftType(swift)} is not projected (${state.message})`);
    return { ir: { ref: name }, swift };
  }

  /** An enum whose value the native side cannot rebuild from TS keeps only its static members (no self to call on). */
  rebuildable(): void {
    for (const d of this.decls as LooseDecl[]) {
      if (d.kind !== "enum" || d.methods === undefined) continue;
      const why = this.undecodable({ ref: d.name }, []);
      if (why === undefined) continue;
      for (const m of d.methods) if (m.static !== true) this.skipped.push(`${String(d.native.swift)}.${String(m.native.swift)}: its self cannot be rebuilt from TypeScript (${why})`);
      const keep = d.methods.filter(m => m.static === true);
      if (keep.length === 0) delete d.methods; else d.methods = keep;
    }
  }
  /** Why a value of `t` cannot come from TS (swift-emit.ts has no decoder for it), or undefined. */
  undecodable(t: IrType, stack: readonly string[]): string | undefined {
    if (typeof t === "string") return undefined;
    if ("opt" in t) return this.undecodable(t.opt as IrType, stack);
    if ("array" in t) return this.undecodable(t.array as IrType, stack);
    if ("map" in t) { const [k, v] = t.map as [IrType, IrType]; return this.undecodable(k, stack) ?? this.undecodable(v, stack); }
    const name = t.ref as string;
    if (stack.includes(name)) return undefined;
    const d = (this.decls as LooseDecl[]).find(x => x.name === name)!;
    const inner = [...stack, name];
    const fields = (fs: ReadonlyArray<{ type: IrType }>): string | undefined => fs.map(f => this.undecodable(f.type, inner)).find(x => x !== undefined);
    if (d.kind === "struct") return d.native.memberwise === true ? fields(d.fields ?? []) : `${String(d.native.swift)} has no public memberwise init`;
    if (d.kind === "enum") return (d.cases ?? []).map(c => fields(c.fields)).find(x => x !== undefined);
    return d.native.shape === "cursor" || d.native.shape === "namespace" ? `${String(d.native.swift)} is a ${String(d.native.shape)}` : undefined;
  }

  /** The module's protocols a type conforms to, the ones those refine included. */
  protocols(info: TypeInfo): TypeInfo[] {
    const out: TypeInfo[] = [];
    const visit = (of: TypeInfo): void => {
      for (const i of of.conforms) {
        const path = i.k === "named" ? this.ownPath(i.name.split(".")) : undefined;
        const p = path === undefined ? undefined : this.types.get(path.join("."));
        if (p === undefined || p.decl.kind !== "protocol" || out.includes(p)) continue;
        out.push(p);
        visit(p);
      }
    };
    if (info.decl.kind !== "protocol") visit(info);
    return out;
  }

  /** `protocol P: Sequence where Self.Element == UInt8` (CryptoKit's Digest): its values are their bytes. */
  isByteSequence(p: TypeInfo): boolean {
    const of = p.decl;
    return of.inherits.some(i => i.k === "named" && /^(Swift\.)?Sequence$/.test(i.name)) &&
      of.where.some(w => w.left === "Self.Element" && w.op === "==" && w.right.k === "named" && /^(Swift\.)?UInt8$/.test(w.right.name));
  }

  superclasses(info: TypeInfo): TypeInfo[] {
    const out: TypeInfo[] = [];
    let cur: TypeInfo | undefined = info;
    while (cur !== undefined) {
      const sup: SType | undefined = cur.decl.inherits[0];
      const path: string[] | undefined = sup?.k === "named" ? this.ownPath(sup.name.split(".")) : undefined;
      cur = path === undefined ? undefined : this.types.get(path.join("."));
      if (cur !== undefined && cur.decl.kind === "class" && !out.includes(cur)) out.push(cur); else cur = undefined;
    }
    return out;
  }

  /** Generic parameters of a function: only `C: Collection, C.Element == T` (an array of T at the call) is projected. */
  genericParams(generics: readonly { name: string; bound: SType | undefined }[], where: readonly SRequirement[], scope: readonly string[],
    subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): ReadonlyMap<string, { ir: IrType; swift: SType }> {
    if (generics.length === 0) return subst;
    const out = new Map(subst);
    for (const g of generics) {
      const conforms = [...(g.bound === undefined ? [] : [g.bound]), ...where.filter(r => r.left === g.name && r.op === ":").map(r => r.right)];
      const element = where.find(r => r.left === `${g.name}.Element` && r.op === "==");
      if (conforms.some(c => c.k === "named" && /^(Foundation\.)?(DataProtocol|ContiguousBytes)$/.test(c.name))) {
        out.set(g.name, this.type({ k: "named", name: "Foundation.Data", args: [] }, scope, subst, at));
        continue;
      }
      const coll = conforms.find(c => c.k === "named" && (c.name === "Swift.Collection" || c.name === "Collection" || c.name === "Swift.Sequence" || c.name === "Sequence"));
      if (coll === undefined || element === undefined) throw new Unsupported(`generic parameter ${g.name} (only a Collection / Sequence of a known element is projected)`);
      const of = this.type(element.right, scope, subst, at);
      out.set(g.name, { ir: { array: of.ir }, swift: { k: "array", of: of.swift } });
    }
    for (const r of where) if (!generics.some(g => r.left === g.name || r.left === `${g.name}.Element`)) throw new Unsupported(`where clause on ${r.left}`);
    return out;
  }

  params(ps: readonly SParam[], scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): unknown[] {
    const names = new ScopeNamer(["self"]);
    return ps.map((p, i) => {
      const name = names.claim(p.name === "_" ? `arg${i}` : p.name);
      const key = at + "." + name;
      const mode = this.policies.get(key);
      if (p.type.k === "fn" && mode !== undefined) {
        const f = p.type;
        if (f.throws || f.async) throw new IrError(key + ": native policies require a synchronous nonthrowing closure");
        const ret = this.type(f.result, scope, subst, at);
        this.policies.delete(key);
        if (mode === "native-sync") {
          // Read the answer once on registration. Even a reentrant UI callback
          // never waits for a JS thread or outlives the native object it returns.
          if (ret.ir === "void") throw new IrError(key + ": native-sync needs a return value");
          return { name, type: ret.ir, native: { swift: printSwiftType(ret.swift), label: p.label, answer: printSwiftType(f) } };
        }
        const args = f.params.map(printSwiftType);
        if (mode !== "capture-before-return" || ret.ir !== "void" || !["Foundation.URL", "Foundation.URL?"].includes(args[0] ?? "") ||
            args.length > 2 || (args.length === 2 && !["Error?", "Swift.Error?"].includes(args[1]!)))
          throw new IrError(key + ": capture-before-return expects (Foundation.URL[?][, Swift.Error?]) -> Void");
        return { name, type: { callback: { mode, params: [{ name: "stagedURL", type: { opt: "string" } }] } },
          native: { swift: printSwiftType(f), label: p.label } };
      }
      if (p.type.k === "fn") return { name, type: this.callback(p.type, p.attrs, scope, subst, at), native: { swift: printSwiftType(this.callbackSwift(p.type, scope, subst, at)), label: p.label } };
      if (p.type.k === "opt" && p.type.of.k === "fn") throw new Unsupported(`optional closure parameter ${p.name}`);
      const t = this.type(p.type, scope, subst, at);
      if (t.ir === "void") throw new Unsupported(`a Void parameter ${p.name}`);
      return { name, type: t.ir, native: { swift: printSwiftType(t.swift), label: p.label } };
    });
  }
  callback(f: Extract<SType, { k: "fn" }>, paramAttrs: readonly string[], scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): IrType {
    const escaping = [...paramAttrs, ...f.attrs].includes("escaping");
    if (f.throws) throw new Unsupported("a throwing closure parameter");
    const ret = this.type(f.result, scope, subst, at);
    if (ret.ir !== "void") throw new Unsupported("a closure parameter returning a value (the native side would block on JS)");
    const params = f.params.map((p, i) => ({ name: f.params.length === 1 ? "value" : `arg${i}`, type: this.type(p, scope, subst, at).ir }));
    return { callback: { params, returns: ret.ir, mode: escaping ? "async" : "native-sync" } };
  }
  callbackSwift(f: Extract<SType, { k: "fn" }>, scope: readonly string[], subst: ReadonlyMap<string, { ir: IrType; swift: SType }>, at: string): SType {
    return { ...f, params: f.params.map(p => this.type(p, scope, subst, at).swift), result: this.type(f.result, scope, subst, at).swift };
  }

  topLevel(decls: readonly SDecl[]): void {
    for (const d of decls) {
      if (d.k === "type" && d.kind !== "extension") {
        const info = this.types.get(d.name)!;
        if (d.generics.length > 0) continue; // instantiated where used
        try { this.ref(info, [], [], new Map(), d.name); } catch (e) { if (!(e instanceof Unsupported)) throw e; }
      } else if (d.k === "func") {
        const at = `${this.module}.${d.name}`;
        const av = this.avail(d.attrs);
        if (av.unavailable) { this.skipped.push(`${at}: unavailable on ${AVAILABILITY_NAME[this.platform]}`); continue; }
        try {
          const gsubst = this.genericParams(d.generics, d.where, [], new Map(), at);
          const ret = this.type(d.result, [], gsubst, at);
          this.decls.push({ kind: "function", name: declarationName(d.name), params: this.params(d.params, [], gsubst, at), returns: ret.ir,
            ...(this.isMain(d.attrs, d.modifiers, []) ? { thread: "main" } : {}), ...(d.async ? { async: true } : {}), requires: { frameworks: [this.module] },
            native: { swift: d.name, member: "func", throws: d.throws, await: d.async, returns: printSwiftType(ret.swift),
              ...(av.version === undefined ? {} : { available: `${AVAILABILITY_NAME[this.platform]} ${av.version}` }) } });
        } catch (e) {
          skipUnsupported(this.skipped, at, e);
        }
      } else if (d.k === "skipped") this.skipped.push(`${this.module}.${d.name}: ${d.what}`);
      else if (d.k === "var") this.skipped.push(`${this.module}.${d.name}: a global variable`);
    }
  }
}

/** Holds a value of a protocol that crosses as a string: the string conforms, what the framework answers need not be one. */
function inputOnly(t: SType): boolean {
  if (t.k === "opt" || t.k === "array") return inputOnly(t.of);
  return (t.k === "some" || t.k === "any") && t.of.k === "named" && STRING_PROTOCOL.test(t.of.name);
}

/** What only the module itself sees: an interface lists `@usableFromInline internal` declarations too. */
function visible(decls: readonly SDecl[]): SDecl[] {
  return decls.filter(d => !("modifiers" in d && d.modifiers.some(m => m === "internal" || m === "private" || m === "fileprivate" || m === "package")))
    .map(d => d.k === "type" ? { ...d, members: visible(d.members) }
      // `options: [String: Any]? = nil` has no wire form: the call leaves it to its default
      : (d.k === "func" || d.k === "init") ? { ...d, params: d.params.filter(p => !(p.hasDefault && /\bAny\b/.test(printSwiftType(p.type)))) } : d);
}

/** Whether `a` is a later OS version than `b`; no version is the earliest. */
function newer(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined) return false;
  const x = a.split(".").map(Number), y = (b ?? "0").split(".").map(Number);
  const at = x.findIndex((part, i) => part !== y[i]);
  return at >= 0 && (at >= y.length || x[at]! > y[at]!);
}

function memberName(d: SDecl): string {
  switch (d.k) {
    case "func": return `${d.name}(${d.params.map(p => `${p.label}:`).join("")})`;
    case "init": return `init(${d.params.map(p => `${p.label}:`).join("")})`;
    case "var": case "typealias": case "type": case "skipped": return d.name;
    case "case": return d.elements.map(e => e.name).join(",");
  }
}

/** A completion-handler method whose async form the importer derived: same base name, labels minus the trailing closure. */
function asyncTwin(f: Extract<SDecl, { k: "func" }>, all: readonly SDecl[]): string | undefined {
  const last = f.params[f.params.length - 1];
  if (f.async || last === undefined || last.type.k !== "fn" || !(last.attrs.includes("escaping") || last.type.attrs.includes("escaping"))) return undefined;
  const labels = f.params.slice(0, -1).map(p => p.label).join(",");
  const twin = all.find(x => x.k === "func" && x.async && x.name === f.name && x.params.map(p => p.label).join(",") === labels);
  return twin === undefined ? undefined : memberName(twin);
}

/** IR method names: the Swift base name when unique in the type, else the base name and its argument labels. */
function names(ms: ReadonlyArray<{ json: Record<string, unknown>; base: string; labels: string[] }>, where: string, skipped: string[]): unknown[] {
  const count = new Map<string, number>();
  for (const m of ms) count.set(m.base, (count.get(m.base) ?? 0) + 1);
  // the members a generated class has from @typelith/bindgen-runtime's Handle
  const taken = new Set(LEASE_MEMBERS);
  const out: unknown[] = [];
  for (const m of ms) {
    const name = irName(count.get(m.base) === 1 ? m.base : m.base + m.labels.filter(l => l !== "_").map(CAP).join(""));
    if (taken.has(name)) { skipped.push(`${where}.${m.base}: the projected name "${name}" is taken`); continue; }
    taken.add(name);
    out.push({ ...m.json, name });
  }
  return out;
}

/** The part of an instance's IR name an argument contributes (`VerificationResult<StoreKit.Transaction>` → `Transaction`). */
function irSuffix(t: SType): string {
  switch (t.k) {
    case "named": { const last = t.name.slice(t.name.lastIndexOf(".") + 1); return [last, ...t.args.map(irSuffix)].join("_"); }
    case "opt": return `Opt_${irSuffix(t.of)}`;
    case "array": return `Array_${irSuffix(t.of)}`;
    case "dict": return `Map_${irSuffix(t.key)}_${irSuffix(t.value)}`;
    default: return "X";
  }
}

/** Lowers a parsed interface for `platform`; `module` overrides the interface's `-module-name` (required without one). */
export function lowerSwift(iface: SInterface, platform: ApplePlatform, module: string | undefined, policies: ReadonlyMap<string, string> = new Map(),
  protocols: readonly string[] = [], inits: readonly string[] = [], mutables: readonly string[] = [],
  mains: readonly string[] = [], extra: readonly { name: string; owner: string | undefined; iface: SInterface }[] = []): Lowered {
  const name = module ?? iface.moduleName;
  if (name === undefined) throw new IrError("bindgen swift: the interface has no `// swift-module-flags: … -module-name`; pass --module");
  const l = new Lowerer(name, platform);
  for (const [key, mode] of policies) l.policies.set(key, mode);
  const own = visible(iface.decls);
  // `--main`: a class whose framework answers on the run loop it was made on, which only the main thread runs
  const decls = own.map(d => d.k === "type" && mains.includes(d.name) ? { ...d, attrs: [...d.attrs, { name: "MainActor", args: "" }] } : d);
  const unknown = mains.find(n => !own.some(d => d.k === "type" && d.name === n));
  if (unknown !== undefined) throw new IrError(`bindgen swift: --main ${unknown}: not a type of ${name}`);
  for (const protocol of protocols) {
    const made = implement(own, protocol, name);
    decls.push(...made.decls);
    for (const [k, v] of made.sources) l.sources.set(k, v);
    const short = made.protocol.slice(made.protocol.lastIndexOf(".") + 1);
    l.implemented.set(short, SYNTHETIC + short);
  }
  for (const cls of mutables) {
    const made = mutable(own, cls, name);
    decls.push(...made.decls);
    for (const [k, v] of made.sources) l.sources.set(k, v);
  }
  // `--init`: an initializer the class inherits from NSObject, which no interface writes down
  for (const cls of inits) decls.push({ k: "type", kind: "extension", name: cls, attrs: [], modifiers: [], generics: [], inherits: [], where: [],
    members: [{ k: "init", attrs: [], modifiers: ["public", "convenience"], failable: false, generics: [], where: [], async: false, throws: false, params: [] }] });
  l.index(decls, [], []);
  for (const dep of extra) {
    if (dep.name === name || (dep.iface.moduleName !== undefined && dep.iface.moduleName !== dep.name))
      throw new IrError(`bindgen swift: expected a separate interface for ${dep.name}`);
    for (const d of visible(dep.iface.decls)) {
      if (d.k !== "type" && d.k !== "typealias") continue;
      if (d.k !== "type" || d.kind !== "extension") {
        if (l.types.has(d.name) || l.topAliases.has(d.name)) throw new IrError(`bindgen swift: ambiguous type ${d.name} in ${dep.name}`);
        l.owners.set(d.name, dep.owner ?? name);
        l.index([d], [], []);
      }
      decls.push(d);
    }
  }
  l.extensions(decls);
  l.topLevel(decls);
  l.rebuildable();
  if (l.policies.size) throw new IrError("unmatched Swift callback: " + [...l.policies.keys()].join(", "));
  return projection(platform, name, l.decls, l.skipped);
}
