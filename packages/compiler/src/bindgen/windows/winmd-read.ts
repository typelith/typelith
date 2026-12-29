// `lith bindgen winmd` reader: ECMA-335 Partition II metadata as Windows ships it in `.winmd` files
// (the SDK's union `Windows.winmd` and every component's own): the PE/COFF image (§25: DOS stub, COFF + optional header,
// section table, the CLI header of data directory 14), the metadata root and its streams — the `#~` tables
// (§24.2.6; every table's row size from HeapSizes and the coded-index widths), `#Strings`, `#Blob`,
// `#GUID` — and the signature blobs (§23.2: method, field and type-spec signatures with GENERICINST, custom modifiers,
// BYREF / SZARRAY) and custom-attribute values. Pure: bytes in, plain data out. No .NET CLR, nothing here
// interprets WinRT (winmd-lower.ts does).

export class WinmdFormatError extends Error {}

/** A type as a signature spells it (§23.2.12). `def` / `ref` / `spec` are rows (1-based) of TypeDef / TypeRef / TypeSpec. */
export type SigType =
  | { readonly k: "prim"; readonly e: number } // ELEMENT_TYPE_BOOLEAN … R8, STRING, OBJECT, I, U
  | { readonly k: "named"; readonly value: boolean; readonly table: "def" | "ref" | "spec"; readonly row: number }
  | { readonly k: "generic"; readonly value: boolean; readonly table: "def" | "ref"; readonly row: number; readonly args: readonly SigType[] }
  | { readonly k: "var"; readonly n: number; readonly method: boolean }
  | { readonly k: "szarray"; readonly of: SigType }
  | { readonly k: "byref"; readonly of: SigType }
  | { readonly k: "ptr"; readonly of: SigType } // an unmanaged pointer (Win32Metadata: `T*`, `void*` as ptr of VOID)
  /** ELEMENT_TYPE_ARRAY (Win32Metadata fixed-size array fields): `len` of the one dimension, undefined for any other shape. */
  | { readonly k: "array"; readonly of: SigType; readonly len: number | undefined }
  | { readonly k: "other"; readonly e: number };
export const E = {
  VOID: 0x01, BOOLEAN: 0x02, CHAR: 0x03, I1: 0x04, U1: 0x05, I2: 0x06, U2: 0x07, I4: 0x08, U4: 0x09, I8: 0x0a, U8: 0x0b,
  R4: 0x0c, R8: 0x0d, STRING: 0x0e, PTR: 0x0f, BYREF: 0x10, VALUETYPE: 0x11, CLASS: 0x12, VAR: 0x13, ARRAY: 0x14,
  GENERICINST: 0x15, TYPEDBYREF: 0x16, I: 0x18, U: 0x19, FNPTR: 0x1b, OBJECT: 0x1c, SZARRAY: 0x1d, MVAR: 0x1e,
  CMOD_REQD: 0x1f, CMOD_OPT: 0x20,
} as const;

export interface MethodSig {
  readonly convention: number;
  readonly hasThis: boolean;
  readonly generic: number;
  readonly ret: SigType | undefined; // undefined: void
  readonly params: readonly SigType[];
}

/** A custom attribute's fixed arguments and its named ones (field / property = value: Win32Metadata's
 *  `[NativeArrayInfo(CountParamIndex = 0)]`). */
export type AttrValue = number | bigint | string | boolean | null;
export interface Attribute {
  /** The attribute type's full name, e.g. `Windows.Foundation.Metadata.GuidAttribute`. */
  readonly type: string;
  readonly args: readonly AttrValue[];
  readonly named: Readonly<Record<string, AttrValue>>;
}
export interface Param { readonly name: string; readonly seq: number; readonly flags: number; readonly attrs: readonly Attribute[] }
export interface ImportMap { readonly library: string; readonly entry: string; readonly flags: number }
export interface Method {
  readonly pinvoke?: ImportMap | undefined;
  readonly row: number;
  readonly name: string;
  readonly flags: number;
  readonly sig: MethodSig;
  /** Param rows by sequence (0 = the return value, when it has a row). */
  readonly params: readonly Param[];
  readonly attrs: readonly Attribute[];
}
export interface Field {
  readonly name: string;
  readonly flags: number;
  readonly type: SigType;
  /** A literal's Constant (enum members): the value of its blob, by the constant's element type. */
  readonly constant: number | bigint | string | undefined;
  readonly attrs: readonly Attribute[];
  /** FieldLayout offset of an explicit-layout field. */
  readonly offset?: number | undefined;
}
export interface TypeDef {
  readonly row: number;
  readonly flags: number;
  readonly namespace: string;
  /** The metadata name, generic arity suffix included (`IVector\`1`). */
  readonly name: string;
  readonly extends: SigType | undefined;
  readonly fields: readonly Field[];
  readonly methods: readonly Method[];
  /** InterfaceImpl rows of this type: the interface and the impl row's own attributes (`[Default]`, `[Overridable]`). */
  readonly interfaces: ReadonlyArray<{ readonly type: SigType; readonly attrs: readonly Attribute[] }>;
  readonly generics: readonly string[];
  readonly attrs: readonly Attribute[];
  /** ClassLayout row: `[StructLayout(Pack, Size)]`. */
  readonly classLayout?: { readonly pack: number; readonly size: number } | undefined;
}
export interface TypeRefRow {
  readonly namespace: string;
  readonly name: string;
  /** The enclosing TypeRef row (1-based) of a nested type's reference. */
  readonly scope?: number | undefined;
}
export interface Winmd {
  /** The Module name (`Windows.winmd` / the component's file name). */
  readonly module: string;
  readonly types: readonly TypeDef[];
  readonly typeRefs: readonly TypeRefRow[];
  /** TypeSpec signatures by row - 1. */
  readonly typeSpecs: readonly SigType[];
  /** NestedClass: nested TypeDef row -> enclosing TypeDef row. */
  readonly nested: ReadonlyMap<number, number>;
}

export const TD = { INTERFACE: 0x20, ABSTRACT: 0x80, SEALED: 0x100, SPECIAL_NAME: 0x400, WINDOWS_RUNTIME: 0x4000, VISIBILITY: 0x7, PUBLIC: 0x1 } as const;
export const MD = { STATIC: 0x10, SPECIAL_NAME: 0x800, RT_SPECIAL_NAME: 0x1000 } as const;
export const PARAM = { IN: 0x1, OUT: 0x2, OPTIONAL: 0x10 } as const;
export const FD = { STATIC: 0x10, LITERAL: 0x40, SPECIAL_NAME: 0x200 } as const;

// ---- byte cursor ------------------------------------------------------------------------------------------------------

class Bytes {
  readonly b: Uint8Array;
  readonly v: DataView;
  constructor(b: Uint8Array) {
    this.b = b;
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  need(at: number, n: number, what: string): void {
    if (at < 0 || at + n > this.b.length) throw new WinmdFormatError(`${what}: out of bounds (offset ${at}, ${n} bytes, file ${this.b.length})`);
  }
  u8(at: number): number { this.need(at, 1, "u8"); return this.b[at]!; }
  u16(at: number): number { this.need(at, 2, "u16"); return this.v.getUint16(at, true); }
  u32(at: number): number { this.need(at, 4, "u32"); return this.v.getUint32(at, true); }
}

/** A blob cursor (signatures, custom attributes). */
class Blob {
  readonly b: Uint8Array;
  pos = 0;
  constructor(b: Uint8Array) { this.b = b; }
  get done(): boolean { return this.pos >= this.b.length; }
  u8(): number {
    if (this.pos >= this.b.length) throw new WinmdFormatError("blob: truncated");
    return this.b[this.pos++]!;
  }
  peek(): number {
    if (this.pos >= this.b.length) throw new WinmdFormatError("blob: truncated");
    return this.b[this.pos]!;
  }
  /** §23.2: a compressed unsigned integer (1, 2 or 4 bytes). */
  compressed(): number {
    const a = this.u8();
    if ((a & 0x80) === 0) return a;
    if ((a & 0xc0) === 0x80) return ((a & 0x3f) << 8) | this.u8();
    if ((a & 0xe0) === 0xc0) return (((a & 0x1f) << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0;
    throw new WinmdFormatError("blob: bad compressed integer");
  }
  fixed(n: number): DataView {
    if (this.pos + n > this.b.length) throw new WinmdFormatError("blob: truncated");
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, n);
    this.pos += n;
    return v;
  }
}

/** §23.2: the length prefix of a blob heap entry. */
function blobAt(heap: Uint8Array, index: number): Uint8Array {
  if (index === 0) return new Uint8Array(0);
  const c = new Blob(heap.subarray(index));
  const n = c.compressed();
  if (index + c.pos + n > heap.length) throw new WinmdFormatError(`#Blob: entry ${index} overruns the heap`);
  return heap.subarray(index + c.pos, index + c.pos + n);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

// ---- tables ------------------------------------------------------------------------------------------------------

/** Column kinds: fixed sizes, heap indexes, simple table indexes (`t<table>`) and coded indexes (`c<name>`). */
type Col = "u8" | "u16" | "u32" | "str" | "guid" | "blob" | number | string;
/** Coded indexes: tag width and the tables in tag order (-1: unused tag). */
const CODED: Readonly<Record<string, readonly number[]>> = {
  TypeDefOrRef: [0x02, 0x01, 0x1b],
  HasConstant: [0x04, 0x08, 0x17],
  HasCustomAttribute: [0x06, 0x04, 0x01, 0x02, 0x08, 0x09, 0x0a, 0x00, 0x0e, 0x17, 0x14, 0x11, 0x1a, 0x1b, 0x20, 0x23, 0x26, 0x27, 0x28, 0x2a, 0x2c, 0x2b],
  HasFieldMarshal: [0x04, 0x08],
  HasDeclSecurity: [0x02, 0x06, 0x20],
  MemberRefParent: [0x02, 0x01, 0x1a, 0x06, 0x1b],
  HasSemantics: [0x14, 0x17],
  MethodDefOrRef: [0x06, 0x0a],
  MemberForwarded: [0x04, 0x06],
  Implementation: [0x26, 0x23, 0x27],
  CustomAttributeType: [-1, -1, 0x06, 0x0a, -1],
  ResolutionScope: [0x00, 0x1a, 0x23, 0x01],
  TypeOrMethodDef: [0x02, 0x06],
};
const tagBits = (n: number): number => { let b = 0; while ((1 << b) < n) b++; return b; };
/** The schema of every table that can appear (a reader must size them all to find the ones after). */
const SCHEMA: ReadonlyMap<number, readonly Col[]> = new Map<number, readonly Col[]>([
  [0x00, ["u16", "str", "guid", "guid", "guid"]], // Module
  [0x01, ["cResolutionScope", "str", "str"]], // TypeRef
  [0x02, ["u32", "str", "str", "cTypeDefOrRef", 0x04, 0x06]], // TypeDef
  [0x03, [0x04]], [0x04, ["u16", "str", "blob"]], // FieldPtr, Field
  [0x05, [0x06]], [0x06, ["u32", "u16", "u16", "str", "blob", 0x08]], // MethodPtr, MethodDef
  [0x07, [0x08]], [0x08, ["u16", "u16", "str"]], // ParamPtr, Param
  [0x09, [0x02, "cTypeDefOrRef"]], // InterfaceImpl
  [0x0a, ["cMemberRefParent", "str", "blob"]], // MemberRef
  [0x0b, ["u16", "cHasConstant", "blob"]], // Constant (type u8 + padding)
  [0x0c, ["cHasCustomAttribute", "cCustomAttributeType", "blob"]], // CustomAttribute
  [0x0d, ["cHasFieldMarshal", "blob"]], [0x0e, ["u16", "cHasDeclSecurity", "blob"]], // FieldMarshal, DeclSecurity
  [0x0f, ["u16", "u32", 0x02]], [0x10, ["u32", 0x04]], [0x11, ["blob"]], // ClassLayout, FieldLayout, StandAloneSig
  [0x12, [0x02, 0x14]], [0x13, [0x14]], [0x14, ["u16", "str", "cTypeDefOrRef"]], // EventMap, EventPtr, Event
  [0x15, [0x02, 0x17]], [0x16, [0x17]], [0x17, ["u16", "str", "blob"]], // PropertyMap, PropertyPtr, Property
  [0x18, ["u16", 0x06, "cHasSemantics"]], [0x19, [0x02, "cMethodDefOrRef", "cMethodDefOrRef"]], // MethodSemantics, MethodImpl
  [0x1a, ["str"]], [0x1b, ["blob"]], [0x1c, ["u16", "cMemberForwarded", "str", 0x1a]], [0x1d, ["u32", 0x04]], // ModuleRef … FieldRVA
  [0x1e, ["u32", "u32"]], [0x1f, ["u32"]], // EncLog, EncMap
  [0x20, ["u32", "u16", "u16", "u16", "u16", "u32", "blob", "str", "str"]], // Assembly
  [0x21, ["u32"]], [0x22, ["u32", "u32", "u32"]], // AssemblyProcessor, AssemblyOS
  [0x23, ["u16", "u16", "u16", "u16", "u32", "blob", "str", "str", "blob"]], // AssemblyRef
  [0x24, ["u32", 0x23]], [0x25, ["u32", "u32", "u32", 0x23]], // AssemblyRefProcessor, AssemblyRefOS
  [0x26, ["u32", "str", "blob"]], [0x27, ["u32", "u32", "str", "str", "cImplementation"]], // File, ExportedType
  [0x28, ["u32", "u32", "str", "cImplementation"]], [0x29, [0x02, 0x02]], // ManifestResource, NestedClass
  [0x2a, ["u16", "u16", "cTypeOrMethodDef", "str"]], [0x2b, ["cMethodDefOrRef", "blob"]], [0x2c, [0x2a, "cTypeDefOrRef"]], // GenericParam …
]);

class Tables {
  readonly rows: number[] = new Array<number>(64).fill(0);
  readonly start: number[] = new Array<number>(64).fill(0);
  readonly widths: number[][] = [];
  readonly offsets: number[][] = [];
  readonly size: number[] = new Array<number>(64).fill(0);
  readonly d: Bytes;
  constructor(d: Bytes) { this.d = d; }
  /** Column `c` (0-based) of row `r` (1-based) of table `t`. */
  get(t: number, r: number, c: number): number {
    if (r < 1 || r > this.rows[t]!) throw new WinmdFormatError(`table 0x${t.toString(16)}: row ${r} of ${this.rows[t]}`);
    const at = this.start[t]! + (r - 1) * this.size[t]! + this.offsets[t]![c]!;
    const w = this.widths[t]![c]!;
    return w === 1 ? this.d.u8(at) : w === 2 ? this.d.u16(at) : this.d.u32(at);
  }
}

/** Decodes a coded index into [table, row]. */
function decode(kind: string, v: number): [number, number] {
  const ts = CODED[kind]!;
  const bits = tagBits(ts.length);
  const t = ts[v & ((1 << bits) - 1)];
  if (t === undefined || t === -1) throw new WinmdFormatError(`${kind}: bad tag ${v & ((1 << bits) - 1)}`);
  return [t, v >>> bits];
}

// ---- the image -----------------------------------------------------------------------------------------------------------

interface Streams { tables: Uint8Array; strings: Uint8Array; blob: Uint8Array; guid: Uint8Array }

/** The metadata root of a PE image (§25.3.3 CLI header → §24.2.1). */
function metadata(d: Bytes): Uint8Array {
  if (d.u16(0) !== 0x5a4d) throw new WinmdFormatError("not a PE image (no MZ header)");
  const pe = d.u32(0x3c);
  if (d.u32(pe) !== 0x00004550) throw new WinmdFormatError("not a PE image (no PE signature)");
  const sections = d.u16(pe + 6);
  const optSize = d.u16(pe + 20);
  const opt = pe + 24;
  const magic = d.u16(opt);
  if (magic !== 0x10b && magic !== 0x20b) throw new WinmdFormatError(`unknown optional header magic 0x${magic.toString(16)}`);
  const dirs = opt + (magic === 0x10b ? 96 : 112);
  const ndirs = d.u32(opt + (magic === 0x10b ? 92 : 108));
  if (ndirs < 15) throw new WinmdFormatError("no CLI header data directory (not a .winmd / managed image)");
  const cliRva = d.u32(dirs + 14 * 8);
  const secTable = opt + optSize;
  const fileOffset = (rva: number): number => {
    for (let i = 0; i < sections; i++) {
      const s = secTable + i * 40;
      const va = d.u32(s + 12), vsize = Math.max(d.u32(s + 8), d.u32(s + 16)), raw = d.u32(s + 20);
      if (rva >= va && rva < va + vsize) return raw + (rva - va);
    }
    throw new WinmdFormatError(`RVA 0x${rva.toString(16)} is in no section`);
  };
  if (cliRva === 0) throw new WinmdFormatError("no CLI header (not a .winmd / managed image)");
  const cli = fileOffset(cliRva);
  const mdRva = d.u32(cli + 8), mdSize = d.u32(cli + 12);
  const md = fileOffset(mdRva);
  d.need(md, mdSize, "metadata");
  return d.b.subarray(md, md + mdSize);
}

function streams(root: Uint8Array): Streams {
  const d = new Bytes(root);
  if (d.u32(0) !== 0x424a5342) throw new WinmdFormatError("bad metadata root signature (expected BSJB)");
  const vlen = d.u32(12);
  let at = 16 + vlen;
  const n = d.u16(at + 2);
  at += 4;
  const out: Partial<Streams> = {};
  for (let i = 0; i < n; i++) {
    const off = d.u32(at), size = d.u32(at + 4);
    let end = at + 8;
    while (d.u8(end) !== 0) end++;
    const name = utf8.decode(root.subarray(at + 8, end));
    at = (end + 4) & ~3;
    d.need(off, size, `stream ${name}`);
    const body = root.subarray(off, off + size);
    if (name === "#~" || name === "#-") out.tables = body;
    else if (name === "#Strings") out.strings = body;
    else if (name === "#Blob") out.blob = body;
    else if (name === "#GUID") out.guid = body;
  }
  if (out.tables === undefined) throw new WinmdFormatError("no #~ stream");
  return { tables: out.tables, strings: out.strings ?? new Uint8Array(1), blob: out.blob ?? new Uint8Array(1), guid: out.guid ?? new Uint8Array(0) };
}

function layout(s: Streams): Tables {
  const d = new Bytes(s.tables);
  const heap = d.u8(6);
  const validLo = d.u32(8), validHi = d.u32(12);
  const t = new Tables(d);
  let at = 24;
  for (let i = 0; i < 64; i++) {
    const present = i < 32 ? (validLo >>> i) & 1 : (validHi >>> (i - 32)) & 1;
    if (present === 0) continue;
    if (!SCHEMA.has(i)) throw new WinmdFormatError(`unknown metadata table 0x${i.toString(16)}`);
    t.rows[i] = d.u32(at);
    at += 4;
  }
  if ((heap & 0x40) !== 0) at += 4; // #- extra data
  const strW = (heap & 1) !== 0 ? 4 : 2, guidW = (heap & 2) !== 0 ? 4 : 2, blobW = (heap & 4) !== 0 ? 4 : 2;
  const width = (c: Col): number => {
    if (c === "u8") return 1;
    if (c === "u16") return 2;
    if (c === "u32") return 4;
    if (c === "str") return strW;
    if (c === "guid") return guidW;
    if (c === "blob") return blobW;
    if (typeof c === "number") return t.rows[c]! < 0x10000 ? 2 : 4;
    const ts = CODED[c.slice(1)]!;
    const max = Math.max(...ts.map(x => x === -1 ? 0 : t.rows[x]!));
    return max < (1 << (16 - tagBits(ts.length))) ? 2 : 4;
  };
  for (let i = 0; i < 64; i++) {
    const cols = SCHEMA.get(i) ?? [];
    const ws = cols.map(width);
    const offs: number[] = [];
    let o = 0;
    for (const w of ws) { offs.push(o); o += w; }
    t.widths[i] = ws;
    t.offsets[i] = offs;
    t.size[i] = o;
    t.start[i] = at;
    at += o * t.rows[i]!;
  }
  d.need(0, at, "#~ tables");
  return t;
}

// ---- signatures --------------------------------------------------------------------------------------------------

function typeDefOrRefEncoded(c: Blob): { table: "def" | "ref" | "spec"; row: number } {
  const v = c.compressed();
  const tag = v & 3;
  if (tag === 3) throw new WinmdFormatError("TypeDefOrRefEncoded: bad tag");
  return { table: tag === 0 ? "def" : tag === 1 ? "ref" : "spec", row: v >>> 2 };
}

function skipMods(c: Blob): void {
  while (!c.done && (c.peek() === E.CMOD_OPT || c.peek() === E.CMOD_REQD)) { c.u8(); typeDefOrRefEncoded(c); }
}

function sigType(c: Blob): SigType {
  skipMods(c);
  const e = c.u8();
  if ((e >= E.BOOLEAN && e <= E.STRING) || e === E.OBJECT || e === E.I || e === E.U) return { k: "prim", e };
  if (e === E.VALUETYPE || e === E.CLASS) return { k: "named", value: e === E.VALUETYPE, ...typeDefOrRefEncoded(c) };
  if (e === E.GENERICINST) {
    const kind = c.u8();
    if (kind !== E.CLASS && kind !== E.VALUETYPE) throw new WinmdFormatError("GENERICINST: expected CLASS or VALUETYPE");
    const t = typeDefOrRefEncoded(c);
    if (t.table === "spec") throw new WinmdFormatError("GENERICINST of a TypeSpec");
    const n = c.compressed();
    const args: SigType[] = [];
    for (let i = 0; i < n; i++) args.push(sigType(c));
    return { k: "generic", value: kind === E.VALUETYPE, table: t.table, row: t.row, args };
  }
  if (e === E.VAR || e === E.MVAR) return { k: "var", n: c.compressed(), method: e === E.MVAR };
  if (e === E.SZARRAY) return { k: "szarray", of: sigType(c) };
  if (e === E.BYREF) return { k: "byref", of: sigType(c) };
  if (e === E.PTR) {
    skipMods(c);
    if (!c.done && c.peek() === E.VOID) { c.u8(); return { k: "ptr", of: { k: "prim", e: E.VOID } }; }
    return { k: "ptr", of: sigType(c) };
  }
  // Win32Metadata uses these (fixed-size array fields, function-pointer typedefs); consume them exactly so the rest of the
  // signature stays aligned, and let the lowering refuse the ones a root really reaches.
  if (e === E.ARRAY) {
    const of = sigType(c);
    const rank = c.compressed();
    const sizes: number[] = [];
    for (let n = c.compressed(); n > 0; n--) sizes.push(c.compressed());
    for (let n = c.compressed(); n > 0; n--) c.compressed(); // lower bounds (signed, but only the width matters here)
    return { k: "array", of, len: rank === 1 ? sizes[0] : undefined };
  }
  if (e === E.FNPTR) { methodSig(c); return { k: "other", e }; }
  if (e === E.TYPEDBYREF) return { k: "other", e };
  throw new WinmdFormatError(`signature: unknown element type 0x${e.toString(16)}`);
}

export function methodSig(blob: Uint8Array | Blob): MethodSig {
  const c = blob instanceof Blob ? blob : new Blob(blob);
  const conv = c.u8();
  const generic = (conv & 0x10) !== 0 ? c.compressed() : 0;
  const n = c.compressed();
  skipMods(c);
  let ret: SigType | undefined;
  if (c.peek() === E.VOID) c.u8();
  else ret = sigType(c);
  const params: SigType[] = [];
  for (let i = 0; i < n; i++) params.push(sigType(c));
  return { convention: conv & 0x0f, hasThis: (conv & 0x20) !== 0, generic, ret, params };
}

function fieldSig(blob: Uint8Array): SigType {
  const c = new Blob(blob);
  if (c.u8() !== 0x06) throw new WinmdFormatError("field signature: expected FIELD (0x06)");
  return sigType(c);
}

// ---- the reader ----------------------------------------------------------------------------------------------------------

/** Reads a `.winmd` (a PE image with ECMA-335 metadata). */
export function readWinmd(bytes: Uint8Array): Winmd {
  const d = new Bytes(bytes);
  const s = streams(metadata(d));
  const t = layout(s);
  const str = (i: number): string => {
    if (i >= s.strings.length) throw new WinmdFormatError(`#Strings: index ${i} out of bounds`);
    let end = i;
    while (end < s.strings.length && s.strings[end] !== 0) end++;
    return utf8.decode(s.strings.subarray(i, end));
  };
  const blob = (i: number): Uint8Array => blobAt(s.blob, i);

  const typeRefs: TypeRefRow[] = [];
  for (let r = 1; r <= t.rows[0x01]!; r++) {
    const [st, sr] = decode("ResolutionScope", t.get(0x01, r, 0));
    typeRefs.push({ name: str(t.get(0x01, r, 1)), namespace: str(t.get(0x01, r, 2)), scope: st === 0x01 ? sr : undefined });
  }
  const nested = new Map<number, number>();
  for (let r = 1; r <= t.rows[0x29]!; r++) nested.set(t.get(0x29, r, 0), t.get(0x29, r, 1));
  const typeSpecs: SigType[] = [];
  for (let r = 1; r <= t.rows[0x1b]!; r++) typeSpecs.push(sigType(new Blob(blob(t.get(0x1b, r, 0)))));
  const defName = (r: number): string => {
    const ns = str(t.get(0x02, r, 2)), n = str(t.get(0x02, r, 1));
    return ns === "" ? n : `${ns}.${n}`;
  };
  const refName = (r: number): string => { const x = typeRefs[r - 1]!; return x.namespace === "" ? x.name : `${x.namespace}.${x.name}`; };

  // custom attributes, by [table, row] of their parent
  const attrs = new Map<number, Attribute[]>();
  const key = (table: number, row: number): number => table * 0x1000000 + row;
  for (let r = 1; r <= t.rows[0x0c]!; r++) {
    const [pt, pr] = decode("HasCustomAttribute", t.get(0x0c, r, 0));
    const [ct, cr] = decode("CustomAttributeType", t.get(0x0c, r, 1));
    let type: string, sig: MethodSig;
    if (ct === 0x0a) {
      const [mt, mr] = decode("MemberRefParent", t.get(0x0a, cr, 0));
      if (mt === 0x01) type = refName(mr);
      else if (mt === 0x02) type = defName(mr);
      else throw new WinmdFormatError(`custom attribute ${r}: constructor on a 0x${mt.toString(16)} parent`);
      sig = methodSig(blob(t.get(0x0a, cr, 2)));
    } else {
      // a MethodDef constructor: find its owner TypeDef by method ranges
      let owner = 0;
      // method ranges ascend with the TypeDef row: the last row starting at or before `cr`
      for (let lo = 1, hi = t.rows[0x02]!; lo <= hi;) {
        const mid = (lo + hi) >> 1;
        if (t.get(0x02, mid, 5) <= cr) { owner = mid; lo = mid + 1; } else hi = mid - 1;
      }
      type = defName(owner);
      sig = methodSig(blob(t.get(0x06, cr, 4)));
    }
    const list = attrs.get(key(pt, pr)) ?? [];
    list.push({ type, ...attrArgs(blob(t.get(0x0c, r, 2)), sig, refName, defName) });
    attrs.set(key(pt, pr), list);
  }
  const attrsOf = (table: number, row: number): Attribute[] => attrs.get(key(table, row)) ?? [];

  // constants by field row
  const constants = new Map<number, number | bigint | string>();
  for (let r = 1; r <= t.rows[0x0b]!; r++) {
    const [pt, pr] = decode("HasConstant", t.get(0x0b, r, 1));
    if (pt !== 0x04) continue;
    const type = t.get(0x0b, r, 0) & 0xff;
    const v = blob(t.get(0x0b, r, 2));
    const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
    const need = (n: number): void => { if (v.length < n) throw new WinmdFormatError(`constant ${r}: truncated`); };
    let value: number | bigint | string;
    switch (type) {
      case E.R4: need(4); value = dv.getFloat32(0, true); break;
      case E.R8: need(8); value = dv.getFloat64(0, true); break;
      case E.STRING: value = String.fromCharCode(...Array.from({ length: v.length >> 1 }, (_, i) => dv.getUint16(2 * i, true))); break;
      case E.BOOLEAN: case E.U1: need(1); value = dv.getUint8(0); break;
      case E.I1: need(1); value = dv.getInt8(0); break;
      case E.I2: need(2); value = dv.getInt16(0, true); break;
      case E.CHAR: case E.U2: need(2); value = dv.getUint16(0, true); break;
      case E.I4: need(4); value = dv.getInt32(0, true); break;
      case E.U4: need(4); value = dv.getUint32(0, true); break;
      case E.I8: need(8); value = dv.getBigInt64(0, true); break;
      case E.U8: need(8); value = dv.getBigUint64(0, true); break;
      default: continue;
    }
    constants.set(pr, value);
  }

  // ClassLayout / FieldLayout (explicit layout and packing)
  const fieldOffsets = new Map<number, number>();
  for (let r = 1; r <= t.rows[0x10]!; r++) fieldOffsets.set(t.get(0x10, r, 1), t.get(0x10, r, 0));
  const classLayouts = new Map<number, { pack: number; size: number }>();
  for (let r = 1; r <= t.rows[0x0f]!; r++) classLayouts.set(t.get(0x0f, r, 2), { pack: t.get(0x0f, r, 0), size: t.get(0x0f, r, 1) });

  // generic parameters by owning TypeDef
  const generics = new Map<number, Array<[number, string]>>();
  for (let r = 1; r <= t.rows[0x2a]!; r++) {
    const [ot, or] = decode("TypeOrMethodDef", t.get(0x2a, r, 2));
    if (ot !== 0x02) continue;
    const list = generics.get(or) ?? [];
    list.push([t.get(0x2a, r, 0), str(t.get(0x2a, r, 3))]);
    generics.set(or, list);
  }
  // interface impls by class
  const impls = new Map<number, Array<{ type: SigType; attrs: Attribute[] }>>();
  for (let r = 1; r <= t.rows[0x09]!; r++) {
    const cls = t.get(0x09, r, 0);
    const [it, ir] = decode("TypeDefOrRef", t.get(0x09, r, 1));
    const list = impls.get(cls) ?? [];
    list.push({ type: namedOf(it, ir, typeSpecs), attrs: attrsOf(0x09, r) });
    impls.set(cls, list);
  }

  // ECMA-335 II.22.22. MemberForwarded is a coded index, not a method id.
  const imports = new Map<number, ImportMap>();
  for (let r = 1; r <= t.rows[0x1c]!; r++) {
    const [table, row] = decode("MemberForwarded", t.get(0x1c, r, 1));
    if (table !== 0x06) continue;
    const scope = t.get(0x1c, r, 3);
    if (!row || row > t.rows[6]! || imports.has(row) || !scope || scope > t.rows[0x1a]!)
      throw new WinmdFormatError("invalid ImplMap method or ModuleRef");
    imports.set(row, { library: str(t.get(0x1a, scope, 0)), entry: str(t.get(0x1c, r, 2)), flags: t.get(0x1c, r, 0) });
  }
  const types: TypeDef[] = [];
  const nTypes = t.rows[0x02]!, nFields = t.rows[0x04]!, nMethods = t.rows[0x06]!, nParams = t.rows[0x08]!;
  for (let r = 1; r <= nTypes; r++) {
    const fieldEnd = r < nTypes ? t.get(0x02, r + 1, 4) : nFields + 1;
    const methodEnd = r < nTypes ? t.get(0x02, r + 1, 5) : nMethods + 1;
    const fields: Field[] = [];
    for (let f = t.get(0x02, r, 4); f < fieldEnd; f++)
      fields.push({ flags: t.get(0x04, f, 0), name: str(t.get(0x04, f, 1)), type: fieldSig(blob(t.get(0x04, f, 2))), constant: constants.get(f), attrs: attrsOf(0x04, f), offset: fieldOffsets.get(f) });
    const methods: Method[] = [];
    for (let m = t.get(0x02, r, 5); m < methodEnd; m++) {
      const paramEnd = m < nMethods ? t.get(0x06, m + 1, 5) : nParams + 1;
      const params: Param[] = [];
      for (let p = t.get(0x06, m, 5); p < paramEnd; p++) params.push({ flags: t.get(0x08, p, 0), seq: t.get(0x08, p, 1), name: str(t.get(0x08, p, 2)), attrs: attrsOf(0x08, p) });
      methods.push({ pinvoke: imports.get(m), row: m, flags: t.get(0x06, m, 2), name: str(t.get(0x06, m, 3)), sig: methodSig(blob(t.get(0x06, m, 4))), params, attrs: attrsOf(0x06, m) });
    }
    const ext = t.get(0x02, r, 3);
    let extendsType: SigType | undefined;
    if (ext !== 0) {
      const [et, er] = decode("TypeDefOrRef", ext);
      if (er !== 0) extendsType = namedOf(et, er, typeSpecs);
    }
    types.push({
      row: r, flags: t.get(0x02, r, 0), name: str(t.get(0x02, r, 1)), namespace: str(t.get(0x02, r, 2)), extends: extendsType,
      fields, methods, interfaces: impls.get(r) ?? [], attrs: attrsOf(0x02, r), classLayout: classLayouts.get(r),
      generics: (generics.get(r) ?? []).sort((a, b) => a[0] - b[0]).map(([, n]) => n),
    });
  }
  const module = t.rows[0x00]! > 0 ? str(t.get(0x00, 1, 1)) : "";
  return { module, types, typeRefs, typeSpecs, nested };
}

function namedOf(table: number, row: number, specs: readonly SigType[]): SigType {
  if (table === 0x1b) {
    const s = specs[row - 1];
    if (s === undefined) throw new WinmdFormatError(`TypeSpec ${row} out of range`);
    return s;
  }
  return { k: "named", value: false, table: table === 0x02 ? "def" : "ref", row };
}

/** §23.3: the fixed arguments of a custom attribute value, typed by its constructor's signature, then its named ones. */
function attrArgs(v: Uint8Array, ctor: MethodSig, refName: (r: number) => string, defName: (r: number) => string): { args: AttrValue[]; named: Record<string, AttrValue> } {
  const named: Record<string, AttrValue> = {};
  if (v.length === 0) return { args: [], named };
  const c = new Blob(v);
  if (c.u8() !== 1 || c.u8() !== 0) throw new WinmdFormatError("custom attribute: bad prolog");
  const serString = (): string | null => {
    if (c.peek() === 0xff) { c.u8(); return null; }
    const n = c.compressed();
    if (c.pos + n > c.b.length) throw new WinmdFormatError("custom attribute: string overruns the value");
    const s = utf8.decode(c.b.subarray(c.pos, c.pos + n));
    c.pos += n;
    return s;
  };
  const args = ctor.params.map((p): AttrValue => {
    if (p.k === "prim") {
      switch (p.e) {
        case E.BOOLEAN: return c.u8() !== 0;
        case E.I1: return c.fixed(1).getInt8(0);
        case E.U1: return c.u8();
        case E.I2: return c.fixed(2).getInt16(0, true);
        case E.CHAR: case E.U2: return c.fixed(2).getUint16(0, true);
        case E.I4: return c.fixed(4).getInt32(0, true);
        case E.U4: return c.fixed(4).getUint32(0, true);
        case E.I8: return c.fixed(8).getBigInt64(0, true);
        case E.U8: return c.fixed(8).getBigUint64(0, true);
        case E.R4: return c.fixed(4).getFloat32(0, true);
        case E.R8: return c.fixed(8).getFloat64(0, true);
        case E.STRING: return serString();
        default: break;
      }
    }
    if (p.k === "named" && p.table !== "spec") {
      const name = p.table === "ref" ? refName(p.row) : defName(p.row);
      if (name === "System.Type") return serString();
      // an enum argument (ThreadingModel, MarshalingType, …): WinRT enums are 32-bit
      if (p.value) return c.fixed(4).getInt32(0, true);
    }
    throw new WinmdFormatError("custom attribute: an argument type this reader does not decode");
  });
  // §23.3 NamedArg: u16 count, then FIELD (0x53) / PROPERTY (0x54), FieldOrPropType, SerString name, the value
  if (c.pos + 2 <= c.b.length) {
    const n = c.fixed(2).getUint16(0, true);
    for (let i = 0; i < n; i++) {
      const kind = c.u8();
      if (kind !== 0x53 && kind !== 0x54) throw new WinmdFormatError("custom attribute: a named argument that is neither a field nor a property");
      let t = c.u8();
      if (t === 0x55) { serString(); t = E.I4; } // an enum: its type name, then (WinRT / Win32 enums here are 32-bit) the value
      const name = serString() ?? "";
      let value: AttrValue;
      switch (t) {
        case E.BOOLEAN: value = c.u8() !== 0; break;
        case E.I1: value = c.fixed(1).getInt8(0); break;
        case E.U1: value = c.u8(); break;
        case E.I2: value = c.fixed(2).getInt16(0, true); break;
        case E.CHAR: case E.U2: value = c.fixed(2).getUint16(0, true); break;
        case E.I4: value = c.fixed(4).getInt32(0, true); break;
        case E.U4: value = c.fixed(4).getUint32(0, true); break;
        case E.I8: value = c.fixed(8).getBigInt64(0, true); break;
        case E.U8: value = c.fixed(8).getBigUint64(0, true); break;
        case E.R4: value = c.fixed(4).getFloat32(0, true); break;
        case E.R8: value = c.fixed(8).getFloat64(0, true); break;
        case E.STRING: case 0x50: value = serString(); break; // 0x50: System.Type
        default: throw new WinmdFormatError(`custom attribute: a named argument of type 0x${t.toString(16)} this reader does not decode`);
      }
      named[name] = value;
    }
  }
  return { args, named };
}

/** The full name a TypeDef / TypeRef row spells (`Windows.Foundation.IAsyncOperation\`1`). */
export function fullName(md: Winmd, table: "def" | "ref", row: number): string {
  const x = table === "def" ? md.types[row - 1] : md.typeRefs[row - 1];
  if (x === undefined) throw new WinmdFormatError(`${table === "def" ? "TypeDef" : "TypeRef"} ${row} out of range`);
  return x.namespace === "" ? x.name : `${x.namespace}.${x.name}`;
}
