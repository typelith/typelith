// `@kotlin.Metadata` decoding for `lith bindgen android`. A Kotlin class file carries its Kotlin view
// in the annotation: `k` (kind: 1 class, 2 file facade, 3 synthetic, 4 multi-file facade, 5 multi-file part), `mv`
// (metadata version), `d1` (protobuf bytes packed into strings: "UTF-8 mode" — a leading U+0000 then one char per byte —
// or the legacy 7-to-8 bit packing) and `d2` (the strings the protobuf's string table indexes). The stream is a
// length-delimited `JvmProtoBuf.StringTableTypes` followed by a `ProtoBuf.Class` (k = 1) or `ProtoBuf.Package` (k = 2, 5).
// Only the subset the projection needs is decoded: names, flags (visibility, `suspend`, `var`, class kind), value
// parameters, types (class id, nullability, arguments; type tables), constructors, the companion object's name, enum
// entries, and the JVM signatures (`JvmMethodSignature` / `JvmPropertySignature`, extension field 100) that tie a
// function or property to the class file's methods and fields. Everything else is skipped by wire type.
import type { Annotation, ElementValue } from "./jvm-class.ts";

export class KotlinMetadataError extends Error {}

export interface KmType {
  /** `kotlin/Int`, `com/example/Outer.Inner` (Kotlin class id: `/` packages, `.` nesting); undefined for a type parameter. */
  readonly classId: string | undefined;
  readonly nullable: boolean;
  /** Type arguments; undefined = a star projection. */
  readonly args: ReadonlyArray<KmType | undefined>;
  /** The `suspend` flag of a function type. */
  readonly suspend: boolean;
}
export interface KmJvmSig { readonly name: string | undefined; readonly desc: string | undefined }
export interface KmParam { readonly name: string; readonly type: KmType; readonly vararg: boolean }
export interface KmFunction {
  readonly name: string;
  readonly visibility: Visibility;
  readonly suspend: boolean;
  readonly typeParams: number;
  readonly receiver: boolean;
  readonly params: readonly KmParam[];
  readonly returns: KmType;
  readonly jvm: KmJvmSig | undefined;
}
export interface KmProperty {
  readonly name: string;
  readonly visibility: Visibility;
  readonly isVar: boolean;
  readonly typeParams: number;
  readonly receiver: boolean;
  readonly returns: KmType;
  readonly field: KmJvmSig | undefined;
  readonly getter: KmJvmSig | undefined;
  readonly setter: KmJvmSig | undefined;
}
export interface KmConstructor { readonly visibility: Visibility; readonly params: readonly KmParam[]; readonly jvm: KmJvmSig | undefined }
export type ClassKind = "class" | "interface" | "enum class" | "enum entry" | "annotation class" | "object" | "companion object";
export type Visibility = "internal" | "private" | "protected" | "public" | "private-to-this" | "local";
export interface KmClass {
  readonly name: string;
  readonly kind: ClassKind;
  readonly visibility: Visibility;
  readonly companion: string | undefined;
  readonly constructors: readonly KmConstructor[];
  readonly functions: readonly KmFunction[];
  readonly properties: readonly KmProperty[];
  readonly enumEntries: readonly string[];
}
export interface KmPackage { readonly functions: readonly KmFunction[]; readonly properties: readonly KmProperty[] }
export interface KotlinMetadata {
  readonly kind: number;
  readonly version: readonly number[];
  readonly cls: KmClass | undefined;
  readonly pkg: KmPackage | undefined;
}

const VISIBILITY: readonly Visibility[] = ["internal", "private", "protected", "public", "private-to-this", "local"];
const CLASS_KIND: readonly ClassKind[] = ["class", "interface", "enum class", "enum entry", "annotation class", "object", "companion object"];
// Flags.java: HAS_ANNOTATIONS bit 0, VISIBILITY bits 1-3, MODALITY bits 4-5, then per declaration kind.
const visibility = (flags: number): Visibility => VISIBILITY[(flags >>> 1) & 7] ?? "local";
const FN_SUSPEND = 1 << 13; // MEMBER_KIND 6-7, OPERATOR 8, INFIX 9, INLINE 10, TAILREC 11, EXTERNAL 12, SUSPEND 13
const PROP_VAR = 1 << 8; // MEMBER_KIND 6-7, IS_VAR 8
const TYPE_SUSPEND = 1; // Type.flags: SUSPEND_TYPE bit 0

/** JvmNameResolverBase.PREDEFINED_STRINGS (a record's `predefined_index`). */
const PREDEFINED = ["kotlin/Any", "kotlin/Nothing", "kotlin/Unit", "kotlin/Throwable", "kotlin/Number", "kotlin/Byte", "kotlin/Double",
  "kotlin/Float", "kotlin/Int", "kotlin/Long", "kotlin/Short", "kotlin/Boolean", "kotlin/Char", "kotlin/CharSequence", "kotlin/String",
  "kotlin/Comparable", "kotlin/Enum", "kotlin/Array", "kotlin/ByteArray", "kotlin/DoubleArray", "kotlin/FloatArray", "kotlin/IntArray",
  "kotlin/LongArray", "kotlin/ShortArray", "kotlin/BooleanArray", "kotlin/CharArray", "kotlin/Cloneable", "kotlin/Annotation",
  "kotlin/collections/Iterable", "kotlin/collections/MutableIterable", "kotlin/collections/Collection", "kotlin/collections/MutableCollection",
  "kotlin/collections/List", "kotlin/collections/MutableList", "kotlin/collections/Set", "kotlin/collections/MutableSet",
  "kotlin/collections/Map", "kotlin/collections/MutableMap", "kotlin/collections/Map.Entry", "kotlin/collections/MutableMap.MutableEntry",
  "kotlin/collections/Iterator", "kotlin/collections/MutableIterator", "kotlin/collections/ListIterator", "kotlin/collections/MutableListIterator"];

/** `d1` → bytes (BitEncoding.decodeBytes). */
export function decodeD1(d1: readonly string[]): Uint8Array {
  let strings = d1;
  if (strings.length > 0 && strings[0]!.length > 0) {
    const marker = strings[0]!.charCodeAt(0);
    if (marker === 0) { // UTF-8 mode: one char per byte
      const s = strings.join("").slice(1);
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c > 0xff) throw new KotlinMetadataError(`d1: char U+${c.toString(16)} in UTF-8 mode`);
        out[i] = c;
      }
      return out;
    }
    if (marker === 0xffff) strings = [strings[0]!.slice(1), ...strings.slice(1)];
  }
  const s = strings.join("");
  const data = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) data[i] = (s.charCodeAt(i) + 0x7f) & 0x7f; // addModuloByte(…, 0x7F)
  const n = Math.floor((7 * data.length) / 8);
  const out = new Uint8Array(n);
  let at = 0;
  let bit = 0;
  for (let i = 0; i < n; i++) { // decode7to8
    const first = data[at]! >>> bit;
    at++;
    const second = ((data[at] ?? 0) & ((1 << (bit + 1)) - 1)) << (7 - bit);
    out[i] = (first + second) & 0xff;
    if (bit === 6) { at++; bit = 0; } else bit++;
  }
  return out;
}

/** The legacy 7-to-8 packing (BitEncoding.encode8to7 + addModuloByte(…, 1)): the inverse of the non-UTF-8 branch above. */
export function encodeD1Legacy(bytes: Uint8Array): string {
  const n = Math.ceil((bytes.length * 8) / 7);
  let s = "";
  for (let g = 0; g < n; g++) { // the bytes' bit stream, LSB first, in 7-bit groups
    let v = 0;
    for (let k = 0; k < 7; k++) {
      const bit = g * 7 + k;
      if ((((bytes[bit >>> 3] ?? 0) >>> (bit & 7)) & 1) !== 0) v |= 1 << k;
    }
    s += String.fromCharCode((v + 1) & 0x7f);
  }
  return s;
}

// ---- protobuf ----

class Pb {
  pos: number;
  readonly end: number;
  readonly b: Uint8Array;
  constructor(b: Uint8Array, start = 0, end = b.length) { this.b = b; this.pos = start; this.end = end; }
  more(): boolean { return this.pos < this.end; }
  byte(): number {
    if (this.pos >= this.end) throw new KotlinMetadataError("protobuf: truncated");
    return this.b[this.pos++]!;
  }
  /** A varint as its low 32 bits (int32 / enum / bool fields), signed. */
  varint(): number {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const x = this.byte();
      if (shift < 32) v |= (x & 0x7f) << shift;
      if ((x & 0x80) === 0) return v | 0;
      if (shift >= 63) throw new KotlinMetadataError("protobuf: varint too long");
    }
  }
  /** A length-delimited field's sub-reader. */
  sub(): Pb {
    const n = this.varint();
    if (n < 0 || this.pos + n > this.end) throw new KotlinMetadataError("protobuf: bad length");
    const r = new Pb(this.b, this.pos, this.pos + n);
    this.pos += n;
    return r;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.sub();
    else if (wire === 5) this.pos += 4;
    else throw new KotlinMetadataError(`protobuf: wire type ${wire}`);
    if (this.pos > this.end) throw new KotlinMetadataError("protobuf: truncated");
  }
  /** Calls `field(number, wire)` for each field; a callback returning false skips it. */
  each(field: (n: number, wire: number) => boolean): void {
    while (this.more()) {
      const key = this.varint();
      const n = key >>> 3;
      const wire = key & 7;
      if (!field(n, wire)) this.skip(wire);
    }
  }
  /** A repeated int32, packed or not. */
  ints(wire: number, into: number[]): void {
    if (wire === 2) { const r = this.sub(); while (r.more()) into.push(r.varint()); } else into.push(this.varint());
  }
}

interface Record_ { range: number; predefined: number | undefined; op: number; string: string | undefined; substring: number[]; replace: number[] }

class Names {
  readonly records: Record_[] = [];
  readonly strings: readonly string[];
  constructor(types: Pb, strings: readonly string[]) {
    this.strings = strings;
    types.each((n, wire) => {
      if (n !== 1 || wire !== 2) return false;
      const r = types.sub();
      const rec: Record_ = { range: 1, predefined: undefined, op: 0, string: undefined, substring: [], replace: [] };
      r.each((m, w) => {
        if (m === 1) rec.range = r.varint();
        else if (m === 2) rec.predefined = r.varint();
        else if (m === 3) rec.op = r.varint();
        else if (m === 4) r.ints(w, rec.substring);
        else if (m === 5) r.ints(w, rec.replace);
        else if (m === 6 && w === 2) { const s = r.sub(); rec.string = new TextDecoder().decode(s.b.subarray(s.pos, s.end)); }
        else return false;
        return true;
      });
      for (let i = 0; i < rec.range; i++) this.records.push(rec);
      return true;
    });
  }
  get(index: number): string {
    const rec = this.records[index];
    let s: string | undefined;
    if (rec?.string !== undefined) s = rec.string;
    else if (rec?.predefined !== undefined) s = PREDEFINED[rec.predefined];
    else s = this.strings[index];
    if (s === undefined) throw new KotlinMetadataError(`string table: no string #${index}`);
    if (rec !== undefined) {
      if (rec.substring.length >= 2) s = s.slice(rec.substring[0], rec.substring[1]);
      if (rec.replace.length >= 2) s = s.split(String.fromCharCode(rec.replace[0]!)).join(String.fromCharCode(rec.replace[1]!));
      if (rec.op === 1) s = s.replace(/\$/g, ".");
      else if (rec.op === 2) s = (s.length >= 2 ? s.slice(1, -1) : s).replace(/\$/g, ".");
    }
    return s;
  }
}

class Decoder {
  readonly names: Names;
  constructor(names: Names) { this.names = names; }

  /** TypeTable { repeated Type type = 1; first_nullable = 2 }: raw sub-readers, resolved on use. */
  table(r: Pb): { types: Pb[]; firstNullable: number } {
    const types: Pb[] = [];
    let firstNullable = -1;
    r.each((n, w) => {
      if (n === 1 && w === 2) types.push(r.sub());
      else if (n === 2) firstNullable = r.varint();
      else return false;
      return true;
    });
    return { types, firstNullable };
  }

  type(r: Pb, table: Table, forceNullable = false): KmType {
    let classId: string | undefined;
    let nullable = forceNullable;
    let flags = 0;
    const args: Array<KmType | undefined> = [];
    r.each((n, w) => {
      if (n === 3) nullable = r.varint() !== 0 || nullable;
      else if (n === 6) classId = this.names.get(r.varint());
      else if (n === 1) flags = r.varint();
      else if (n === 2 && w === 2) {
        const a = r.sub();
        let projection = 2; // INV
        let t: KmType | undefined;
        a.each((m, aw) => {
          if (m === 1) projection = a.varint();
          else if (m === 2 && aw === 2) t = this.type(a.sub(), table);
          else if (m === 3) t = this.typeAt(a.varint(), table);
          else return false;
          return true;
        });
        args.push(projection === 3 ? undefined : t); // STAR = 3
      } else return false;
      return true;
    });
    return { classId, nullable, args, suspend: (flags & TYPE_SUSPEND) !== 0 };
  }
  typeAt(id: number, table: Table): KmType {
    const t = table?.types[id];
    if (t === undefined) throw new KotlinMetadataError(`type table: no type #${id}`);
    return this.type(new Pb(t.b, t.pos, t.end), table, table!.firstNullable >= 0 && id >= table!.firstNullable);
  }
  sig(r: Pb): KmJvmSig {
    let name: string | undefined;
    let desc: string | undefined;
    r.each((n) => {
      if (n === 1) name = this.names.get(r.varint());
      else if (n === 2) desc = this.names.get(r.varint());
      else return false;
      return true;
    });
    return { name, desc };
  }
  param(r: Pb, table: Table): KmParam {
    let name = "";
    let type: KmType | undefined;
    let vararg = false;
    r.each((n, w) => {
      if (n === 2) name = this.names.get(r.varint());
      else if (n === 3 && w === 2) type = this.type(r.sub(), table);
      else if (n === 5) type = this.typeAt(r.varint(), table);
      else if ((n === 4 && w === 2) || n === 6) { vararg = true; return false; }
      else return false;
      return true;
    });
    if (type === undefined) throw new KotlinMetadataError(`value parameter ${name}: no type`);
    return { name, type, vararg };
  }
  /** A message whose own type_table is field 30 (Function, Constructor's owner Class / Package): find it first. */
  ownTable(r: Pb, outer: Table): Table {
    const probe = new Pb(r.b, r.pos, r.end);
    let t: Table = outer;
    probe.each((n, w) => { if (n === 30 && w === 2) { t = this.table(probe.sub()); return true; } return false; });
    return t;
  }
  fn(r: Pb, outer: Table): KmFunction {
    const table = this.ownTable(r, outer);
    let flags = 6;
    let name = "";
    let returns: KmType | undefined;
    let typeParams = 0;
    let receiver = false;
    const params: KmParam[] = [];
    let jvm: KmJvmSig | undefined;
    r.each((n, w) => {
      if (n === 9 || n === 1) { const f = r.varint(); if (n === 9) flags = f; else if (flags === 6) flags = f; }
      else if (n === 2) name = this.names.get(r.varint());
      else if (n === 3 && w === 2) returns = this.type(r.sub(), table);
      else if (n === 7) returns = this.typeAt(r.varint(), table);
      else if (n === 4) { typeParams++; return false; }
      else if (n === 5 || n === 8) { receiver = true; return false; }
      else if (n === 6 && w === 2) params.push(this.param(r.sub(), table));
      else if (n === 100 && w === 2) jvm = this.sig(r.sub());
      else return false;
      return true;
    });
    if (returns === undefined) throw new KotlinMetadataError(`function ${name}: no return type`);
    return { name, visibility: visibility(flags), suspend: (flags & FN_SUSPEND) !== 0, typeParams, receiver, params, returns, jvm };
  }
  prop(r: Pb, table: Table): KmProperty {
    let flags = 518;
    let name = "";
    let returns: KmType | undefined;
    let typeParams = 0;
    let receiver = false;
    let field: KmJvmSig | undefined;
    let getter: KmJvmSig | undefined;
    let setter: KmJvmSig | undefined;
    r.each((n, w) => {
      if (n === 11 || n === 1) { const f = r.varint(); if (n === 11) flags = f; else if (flags === 518) flags = f; }
      else if (n === 2) name = this.names.get(r.varint());
      else if (n === 3 && w === 2) returns = this.type(r.sub(), table);
      else if (n === 9) returns = this.typeAt(r.varint(), table);
      else if (n === 4) { typeParams++; return false; }
      else if (n === 5 || n === 10) { receiver = true; return false; }
      else if (n === 100 && w === 2) {
        const s = r.sub();
        s.each((m, sw) => {
          if (m === 1 && sw === 2) field = this.sig(s.sub());
          else if (m === 3 && sw === 2) getter = this.sig(s.sub());
          else if (m === 4 && sw === 2) setter = this.sig(s.sub());
          else return false;
          return true;
        });
      } else return false;
      return true;
    });
    if (returns === undefined) throw new KotlinMetadataError(`property ${name}: no type`);
    return { name, visibility: visibility(flags), isVar: (flags & PROP_VAR) !== 0, typeParams, receiver, returns, field, getter, setter };
  }
  ctor(r: Pb, table: Table): KmConstructor {
    let flags = 6;
    const params: KmParam[] = [];
    let jvm: KmJvmSig | undefined;
    r.each((n, w) => {
      if (n === 1) flags = r.varint();
      else if (n === 2 && w === 2) params.push(this.param(r.sub(), table));
      else if (n === 100 && w === 2) jvm = this.sig(r.sub());
      else return false;
      return true;
    });
    return { visibility: visibility(flags), params, jvm };
  }
  cls(r: Pb): KmClass {
    const table = this.ownTable(r, undefined);
    let flags = 6;
    let name = "";
    let companion: string | undefined;
    const constructors: KmConstructor[] = [];
    const functions: KmFunction[] = [];
    const properties: KmProperty[] = [];
    const enumEntries: string[] = [];
    r.each((n, w) => {
      if (n === 1) flags = r.varint();
      else if (n === 3) name = this.names.get(r.varint());
      else if (n === 4) companion = this.names.get(r.varint());
      else if (n === 8 && w === 2) constructors.push(this.ctor(r.sub(), table));
      else if (n === 9 && w === 2) functions.push(this.fn(r.sub(), table));
      else if (n === 10 && w === 2) properties.push(this.prop(r.sub(), table));
      else if (n === 13 && w === 2) {
        const e = r.sub();
        e.each((m) => { if (m === 1) { enumEntries.push(this.names.get(e.varint())); return true; } return false; });
      } else return false;
      return true;
    });
    return { name, kind: CLASS_KIND[(flags >>> 6) & 7] ?? "class", visibility: visibility(flags), companion, constructors, functions, properties, enumEntries };
  }
  pkg(r: Pb): KmPackage {
    const table = this.ownTable(r, undefined);
    const functions: KmFunction[] = [];
    const properties: KmProperty[] = [];
    r.each((n, w) => {
      if (n === 3 && w === 2) functions.push(this.fn(r.sub(), table));
      else if (n === 4 && w === 2) properties.push(this.prop(r.sub(), table));
      else return false;
      return true;
    });
    return { functions, properties };
  }
}
type Table = { types: Pb[]; firstNullable: number } | undefined;

const strs = (v: ElementValue | undefined): string[] =>
  v?.k === "array" ? v.values.map(x => (x.k === "const" && typeof x.value === "string" ? x.value : "")) : [];
const ints = (v: ElementValue | undefined): number[] =>
  v?.k === "array" ? v.values.map(x => (x.k === "const" && typeof x.value === "number" ? x.value : 0)) : [];

/** Decodes a class file's `@kotlin.Metadata` (undefined when it has none, or is of a kind the projection does not read). */
export function kotlinMetadata(annotations: readonly Annotation[]): KotlinMetadata | undefined {
  const a = annotations.find(x => x.type === "Lkotlin/Metadata;");
  if (a === undefined) return undefined;
  const k = a.elements.get("k");
  const kind = k?.k === "const" && typeof k.value === "number" ? k.value : 1;
  const version = ints(a.elements.get("mv"));
  if (kind !== 1 && kind !== 2 && kind !== 5) return { kind, version, cls: undefined, pkg: undefined };
  const bytes = decodeD1(strs(a.elements.get("d1")));
  const r = new Pb(bytes);
  const names = new Names(r.sub(), strs(a.elements.get("d2")));
  const d = new Decoder(names);
  const rest = new Pb(bytes, r.pos);
  return kind === 1 ? { kind, version, cls: d.cls(rest), pkg: undefined } : { kind, version, cls: undefined, pkg: d.pkg(rest) };
}

// ---- encoding (test fixtures: the inverse of the subset above) ----

/** A protobuf message writer for hand-encoded metadata fixtures. */
export class PbWriter {
  readonly out: number[] = [];
  varint(v: number): this {
    let x = v < 0 ? BigInt.asUintN(64, BigInt(v)) : BigInt(v);
    do {
      const b = Number(x & 0x7fn);
      x >>= 7n;
      this.out.push(x === 0n ? b : b | 0x80);
    } while (x !== 0n);
    return this;
  }
  int(field: number, v: number): this { return this.varint(field << 3).varint(v); }
  msg(field: number, m: PbWriter | Uint8Array): this {
    const bytes = m instanceof PbWriter ? m.out : [...m];
    this.varint((field << 3) | 2).varint(bytes.length);
    this.out.push(...bytes);
    return this;
  }
  str(field: number, s: string): this { return this.msg(field, new TextEncoder().encode(s)); }
  bytes(): Uint8Array { return new Uint8Array(this.out); }
}

/** `d1` in UTF-8 mode (what current kotlinc writes): U+0000 then one char per byte. */
export function encodeD1(bytes: Uint8Array): string[] {
  let s = "\u0000";
  for (const b of bytes) s += String.fromCharCode(b);
  return [s];
}
