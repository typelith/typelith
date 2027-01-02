// Segments: the sealed, read-only TreeSeg, the mutable WorkSeg, and their flat side tables.

import { pushTo } from "./arrays.ts";
import { growI32 } from "../types/int-tuples.ts";
import { sha256Bytes } from "../shared/hash.ts";
import { TypeTable } from "../types/types.ts";
import { decodeWtf8, encodeWtf8 } from "../wire/wtf8.ts";
import { NO_DEF, NO_EXPANSION, NO_NODE, NO_STR, NO_TYPE, asBindingId, asDefRef, asExpansionId, asExtraOffset, asLocalTypeId, asNodeId, asStrId, makeDefKey, viewUint8, type AlignedBuffer8, type BindingId, type DefKey, type DefRef, type ExpansionId, type ExtraOffset, type Sha256Hex, type LocalTypeId, type ModuleKey, type NodeId, type StrId } from "../ids.ts";
import {
  NK_NONE,
  SH_HEAD_SLICE,
  SH_SLICE,
  isValidNodeKind,
  packKindFlags,
  schemaOf,
  unpackFlags,
  unpackKind,
  type NodeKind,
  type NodeOf,
} from "../schema.ts";

export type TreeStage = "tir" | "hir";

// ---- 1. Strings are encoded as WTF-8, only in wtf8.ts (keeps lone surrogates) ----

// ---- 2. String table (StrId 0 is always "") ----

export interface ReadonlyStringTable {
  readonly count: number;
  get(id: StrId): string;
  encodeWire(): { readonly offsets: Uint32Array; readonly bytes: Uint8Array };
}

export class FrozenStringTable implements ReadonlyStringTable {
  readonly count: number;
  private readonly offsets: Uint32Array;
  private readonly bytes: Uint8Array;
  private readonly cache: (string | undefined)[];

  constructor(offsets: Uint32Array, bytes: Uint8Array) {
    if (offsets.length < 2 || offsets[0] !== 0 || offsets[1] !== 0) {
      throw new Error("LTRE strings: StrId 0 must be empty string");
    }
    this.count = offsets.length - 1;
    this.offsets = offsets;
    this.bytes = bytes;
    this.cache = new Array<string | undefined>(this.count);
    this.cache[0] = "";
  }

  get(id: StrId): string {
    const idx = id as number;
    if (idx < 0 || idx >= this.count) throw new RangeError(`StrId out of bounds: ${idx}/${this.count}`);
    const hit = this.cache[idx];
    if (hit !== undefined) return hit;
    const start = this.offsets[idx]!;
    const end = this.offsets[idx + 1]!;
    const decoded = decodeWtf8(this.bytes, start, end);
    this.cache[idx] = decoded;
    return decoded;
  }

  encodeWire(): { readonly offsets: Uint32Array; readonly bytes: Uint8Array } {
    return { offsets: this.offsets, bytes: this.bytes };
  }
}

export class WorkStringTable implements ReadonlyStringTable {
  private readonly list: string[] = [""];
  private readonly map = new Map<string, StrId>([["", NO_STR]]);

  get count(): number {
    return this.list.length;
  }

  get(id: StrId): string {
    const idx = id as number;
    const s = this.list[idx];
    if (s === undefined) throw new RangeError(`StrId out of bounds: ${idx}/${this.list.length}`);
    return s;
  }

  intern(text: string): StrId {
    const existing = this.map.get(text);
    if (existing !== undefined) return existing;
    const id = asStrId(this.list.length);
    this.list.push(text);
    this.map.set(text, id);
    return id;
  }

  /** The position of a row can carry information even when two rows have the same text. */
  private append(text: string): void {
    if (!this.map.has(text)) this.map.set(text, asStrId(this.list.length));
    this.list.push(text);
  }

  static fromRows(rows: readonly string[]): WorkStringTable {
    const tbl = new WorkStringTable();
    for (const text of rows) tbl.append(text);
    return tbl;
  }

  /** Every StrId of `src` keeps its row, also a string `src` holds twice: the checker keys its table by bytes, and one JS string has two byte forms
   *  when an enum initializer joins a surrogate pair (`"\ud83d" + "\ude00"`). Interning finds the first row. */
  static fromReadonly(src: ReadonlyStringTable): WorkStringTable {
    const tbl = new WorkStringTable();
    for (let i = 1; i < src.count; i++) tbl.append(src.get(asStrId(i)));
    return tbl;
  }

  encodeWire(): { readonly offsets: Uint32Array; readonly bytes: Uint8Array } {
    const n = this.list.length;
    // Only ASCII has as many bytes as units: then one string holds all rows, and their lengths are the offsets.
    const joined = this.list.join(""), ascii = encodeWtf8(joined);
    if (ascii.byteLength === joined.length) {
      const offsets = new Uint32Array(n + 1);
      for (let i = 0, at = 0; i < n; i++) offsets[i + 1] = at += this.list[i]!.length;
      return { offsets, bytes: ascii };
    }
    const chunks: Uint8Array[] = new Array<Uint8Array>(n);
    const offsets = new Uint32Array(n + 1);
    let total = 0;
    offsets[0] = 0;
    for (let i = 0; i < n; i++) {
      const chunk = i === 0 ? new Uint8Array(0) : encodeWtf8(this.list[i]!);
      chunks[i] = chunk;
      total += chunk.byteLength;
      offsets[i + 1] = total;
    }
    const bytes = new Uint8Array(total);
    let pos = 0;
    for (let i = 1; i < n; i++) {
      const c = chunks[i]!;
      bytes.set(c, pos);
      pos += c.byteLength;
    }
    return { offsets, bytes };
  }
}

// ---- 3. Row sizes of the side tables, kinds of entries, encoding of DefRef ----

export const IMPORT_STRIDE = 4; // [moduleKeyStr, declPathStr, kind, localTypeId]
export const EXPORT_STRIDE = 4; // [exportNameStr, targetDef, reexportModStr, flags]
/**
 * A row of SEC_DECLS: [declPathStr, nameStr, kind, typeId, flags, bodyNode, ownerDecl, parameterInit, literalInit, captureOffset].
 * nameStr is the name in JavaScript (an accessor is "x", told apart by DECL_GETTER / DECL_SETTER; static by DECL_FLAG_STATIC; an anonymous
 * one is "" with DECL_FLAG_ANONYMOUS). ownerDecl is the declIndex of the DECL_CLASS a member belongs to (field, constructor, method,
 * accessor, DECL_SUPER), else -1. declPath is only the opaque, unique key for DefKeys across modules: never split it, test its prefix or
 * derive structure from it. captureOffset points to [hash, wordCount, ...captureWords] in extra (0: no captures).
 * For a DECL_CLASS / DECL_IFACE, which capture nothing, it points to the variances of the type parameters, `[0, count, ...codes]`
 * (`declVarianceCodes`).
 */
export const DECL_STRIDE = 10;
export const BIND_STRIDE = 4;   // [nameStr, typeId, kindAndFlags, ownerOrDef] (row 0 is NO_BIND)

export const IMP_VALUE = 1 as const;
export const IMP_FUNC = 2 as const;
export const IMP_CLASS = 3 as const;
export const IMP_TYPE = 4 as const;
export const IMP_NAMESPACE = 5 as const;

export const EXP_TYPE_ONLY = 1 as const;
export const EXP_STAR = 2 as const;

export const DECL_FUNC = 1 as const;
export const DECL_CLASS = 2 as const;
export const DECL_GLOBAL = 3 as const;
export const DECL_ENUM = 4 as const;
export const DECL_METHOD = 5 as const;
export const DECL_CTOR = 6 as const;
export const DECL_GETTER = 7 as const;
export const DECL_SETTER = 8 as const;
/** A field of a class (fe/assemble/decls.ts; defined here because the macro editor writes fields of literal classes) */
export const DECL_FIELD = 9 as const;
/** Carries the TY_CLASS reference to the base class where there is no AST body */
export const DECL_SUPER = 10 as const;
/** The structure of an interface, in the type namespace (defined here because the verifier distinguishes the namespaces) */
export const DECL_IFACE = 11 as const;
/** A receiver property that a super assignment may create, initially absent. */
export const DECL_SHADOW = 12 as const;

/**
 * All flags of declarations (the flags column of SEC_DECLS). Bits are given out only here.
 */
export const DECL_FLAGS = {
  /** Ambient (declare) */
  AMBIENT: 1,
  /** Static class member */
  STATIC: 4,
  /** `private` in TS */
  PRIVATE: 8,
  /** `protected` in TS */
  PROTECTED: 16,
  /** `#private` in JS */
  HASH_PRIVATE: 32,
  /** `readonly` field */
  READONLY: 64,
  /** Abstract class or method */
  ABSTRACT: 128,
  /** async function or method (its TIR node has FLAG_FN_ASYNC) */
  ASYNC: 512,
  /** Generator function or method (FLAG_FN_GENERATOR) */
  GENERATOR: 1024,
  /**
   * DECL_CLASS: the anonymous final class an object literal is lowered to. Its members are lexically where the literal
   * is: tv-verify-tir checks their scope where it is constructed, and t6-closures lets the instance carry captures.
   * fe/assemble/classes.ts registers its own keys by the shape of the literal
   */
  LITERAL: 2048,
  /** Member of a literal class that is an own enumerable string key of the object (listed by Object.keys / entries in source order) */
  ENUMERABLE: 4096,
  /** Function declaration at the top level of a module (`lithEmitTir` marks TK_FUNC_DECL roots; local functions and closures made by t6 do not have it) */
  TOPLEVEL: 8192,
  /** Class member (field, accessor, method) with `@reflect` of `lith:reflect`: its reflection data gets adapters to read, write or call it */
  REFLECT: 16384,
  /** a `function` declaration / expression with an own `prototype` (FLAG_FN_PROTOTYPE on its node) */
  FN_PROTOTYPE: 65536,
  /** Another name of a macro: all the function does, or does behind `if (atCaller)`, is to hand its parameters on to one (fe/checker/macros.ts). */
  MACRO_NAME: 131072,
  /**
   * A declaration without a name in JavaScript: anonymous class expressions and function values, and functions and classes the compiler makes
   * (`@new`, `@static_init`, closures and anonymous classes of t6). Its name and its `.name` are "": nothing is guessed from a "$", "@" or "<".
   */
  ANONYMOUS: 262144,
  NO_SIDE_EFFECTS: 524288,
  /**
   * Definite initialization by constructors (fe/passes/t6/t6-definite-init.ts). On a DECL_FIELD (instance field): written on every path from the
   * constructor to a normal exit before `this` escapes, and not read before. On a DECL_CTOR: `this` does not escape in it. A field is
   * definitely initialized if its row has the bit and the row of every ancestor's constructor has it.
   */
  DEFINITELY_INIT: 1048576,
  /**
   * Hidden field: no own property that JavaScript sees (skipped by key enumeration, serialization and reflection). The checker gives auto-accessors
   * (`accessor m`) and getters with a macro decorator such a slot (`storageFieldName`). Hidden like `#x`, but with a normal name and no brand.
   */
  HIDDEN: 2097152,
  /** The DECL_GETTER and DECL_SETTER the checker writes for `accessor m`: one member to a macro (DecoratorView.memberKind), not a written pair. */
  AUTO_ACCESSOR: 4194304,
  /** DECL_CTOR: the constructor stores `this.name` (fe/passes/t6/t6-definite-init.ts). The own-key order of errors needs it. */
  STORES_NAME: 8388608,
  /** A field or getter of the library with the mark `@nonEnumerable` (lith:internal:core): an own property that Object.keys does not list. On a class: every field its instances get from it. */
  NON_ENUMERABLE: 16777216,
} as const;

/** The hidden storage field of an auto-accessor or decorated getter `member` (DECL_FLAG_HIDDEN). */
export function storageFieldName(member: string): string {
  return `${member}$storage`;
}

/** The hidden field (DECL_FLAG_HIDDEN) that is `true` once the private instance field `member` is defined; only where that can be asked too early (checker/tir/names.ts lateBrands). */
export function brandFieldName(member: string): string {
  return `@brand${member}`;
}

export const DECL_FLAG_NON_ENUMERABLE = DECL_FLAGS.NON_ENUMERABLE;
export const DECL_FLAG_NO_SIDE_EFFECTS = DECL_FLAGS.NO_SIDE_EFFECTS;
export const DECL_FLAG_AMBIENT = DECL_FLAGS.AMBIENT;
export const DECL_FLAG_STATIC = DECL_FLAGS.STATIC;
export const DECL_FLAG_PRIVATE = DECL_FLAGS.PRIVATE;
export const DECL_FLAG_PROTECTED = DECL_FLAGS.PROTECTED;
export const DECL_FLAG_HASH_PRIVATE = DECL_FLAGS.HASH_PRIVATE;
export const DECL_FLAG_READONLY = DECL_FLAGS.READONLY;
export const DECL_FLAG_ABSTRACT = DECL_FLAGS.ABSTRACT;
export const DECL_FLAG_ASYNC = DECL_FLAGS.ASYNC;
export const DECL_FLAG_GENERATOR = DECL_FLAGS.GENERATOR;
export const DECL_FLAG_LITERAL = DECL_FLAGS.LITERAL;
export const DECL_FLAG_ENUMERABLE = DECL_FLAGS.ENUMERABLE;
export const DECL_FLAG_TOPLEVEL = DECL_FLAGS.TOPLEVEL;
export const DECL_FLAG_REFLECT = DECL_FLAGS.REFLECT;
export const DECL_FLAG_FN_PROTOTYPE = DECL_FLAGS.FN_PROTOTYPE;
export const DECL_FLAG_MACRO_NAME = DECL_FLAGS.MACRO_NAME;
export const DECL_FLAG_ANONYMOUS = DECL_FLAGS.ANONYMOUS;
export const DECL_FLAG_DEFINITELY_INIT = DECL_FLAGS.DEFINITELY_INIT;
export const DECL_FLAG_HIDDEN = DECL_FLAGS.HIDDEN;
export const DECL_FLAG_AUTO_ACCESSOR = DECL_FLAGS.AUTO_ACCESSOR;
export const DECL_FLAG_STORES_NAME = DECL_FLAGS.STORES_NAME;
/** "No owner" in the ownerDecl column */
export const NO_OWNER_DECL = -1;

export {
  BIND_LET, BIND_CONST, BIND_PARAM, BIND_FUNC, BIND_CLASS, BIND_IMPORT, BIND_CATCH, BIND_TEMP, BIND_FLAG_CAPTURED, BIND_FLAG_MUTATED, BIND_FLAG_BOXED, BIND_FLAG_TDZ, BIND_FLAG_PER_ITER, BIND_FLAG_HAS_DEFAULT, BIND_FLAG_PARAM_PATTERN,
} from "../shared/bind-kinds.ts";
import { BIND_LET, BIND_TEMP } from "../shared/bind-kinds.ts";

export function makeLocalDefRef(declIndex: number): DefRef {
  return asDefRef(((declIndex + 1) << 1) | 0);
}

export function makeImportDefRef(importIndex: number): DefRef {
  return asDefRef(((importIndex + 1) << 1) | 1);
}

export function isImportDefRef(ref: DefRef): boolean {
  return (ref as number) > 0 && ((ref as number) & 1) === 1;
}

export function isLocalDefRef(ref: DefRef): boolean {
  return (ref as number) > 0 && ((ref as number) & 1) === 0;
}

export function defRefIndex(ref: DefRef): number {
  return ((ref as number) >>> 1) - 1;
}

export interface ImportRecord {
  readonly moduleKey: ModuleKey;
  readonly declPath: string;
  readonly defKey: DefKey;
  readonly kind: number;
  readonly localTypeId: LocalTypeId;
}

export interface ExportRecord {
  readonly exportName: string;
  readonly targetDef: DefRef;
  readonly reexportModule: ModuleKey | undefined;
  readonly flags: number;
}

export interface DeclRecord {
  readonly declPath: string;
  readonly name: string;
  readonly kind: number;
  readonly typeId: LocalTypeId;
  readonly flags: number;
  readonly bodyNode: NodeId;
  /** Parameter initialisation, executed at invocation before the body. */
  readonly parameterInit: NodeId;
  readonly literalInit: NodeId;
  /** 32-bit digest of the closure's capture layout, written by t6-closures (0: no captures; kept in the L2 HIR cache) */
  readonly captureHash: number;
  readonly captureOffset: number;
  /** declIndex of the DECL_CLASS a member belongs to, else NO_OWNER_DECL (-1) */
  readonly ownerDecl: number;
}

/**
 * The variance side words of a DECL_CLASS / DECL_IFACE row: its captureOffset column points at `[0, count, ...codes]` in extra
 * (the same `[hash, wordCount, ...words]` block shape the closure captures use, so every copy of the extra pool carries it), one
 * code per type parameter in declaration order (0 invariant, 1 covariant, 2 contravariant, 3 bivariant; fe/assemble/classes.ts).
 * undefined: the declaration has no type parameters. Classes and interfaces never carry closure captures.
 */
export function declVarianceCodes(seg: ReadableSeg, row: DeclRecord): readonly number[] | undefined {
  if (row.kind !== DECL_CLASS && row.kind !== DECL_IFACE) return undefined;
  const start = row.captureOffset;
  if (start === 0) return undefined;
  const count = seg.extraAt(start + 1);
  const codes: number[] = [];
  for (let i = 0; i < count; i++) codes.push(seg.extraAt(start + 2 + i));
  return codes;
}

export interface BindRecord {
  readonly name: string;
  readonly typeId: LocalTypeId;
  readonly kindAndFlags: number;
  readonly ownerOrDef: number;
}

// ---- 4. ReadableSeg: what TreeSeg and WorkSeg have in common ----

export interface ReadableSeg {
  readonly stage: TreeStage;
  readonly moduleKey: ModuleKey;
  readonly hasMacroCalls: boolean;
  readonly nodeCount: number;
  readonly nodes: Int32Array;
  readonly extra: Int32Array;
  readonly pos: Uint32Array;
  readonly origin: Int32Array;
  readonly roots: Int32Array;
  readonly strings: ReadonlyStringTable;
  readonly importWords: Int32Array;
  readonly exportWords: Int32Array;
  readonly declWords: Int32Array;
  readonly bindWords: Int32Array;
  readonly typeWords: Int32Array;
  /**
   * The type table of SEC_TYPES, decoded once per segment. Read-only in a TreeSeg; in a WorkSeg it is the live table t2..t6 intern into.
   */
  readonly types: TypeTable;
  readonly lineStarts: Uint32Array | undefined;
  /** The triples of SEC_COLLECTIONS (undefined when there are none) */
  readonly collectionWords: Int32Array | undefined;
  /** The entries of SEC_COLLECTIONS, in the order they were emitted */
  collections(): CollectionEntry[];

  // boolean and not a type predicate: NodeOf<K> is just NodeId, so `id is NodeId` would narrow id to never in the false branch, and never is
  // assignable to everything: uses of id there would not be checked
  is(id: NodeId, kind: NodeKind): boolean;
  at<K extends NodeKind>(id: NodeId, kind: K): NodeOf<K>;
  kindOf(id: NodeId): NodeKind | typeof NK_NONE;
  flagsOf(id: NodeId): number;
  typeOf(id: NodeId): LocalTypeId;
  extraAt(index: number): number;
  slotA(id: NodeId): number;
  slotB(id: NodeId): number;
  posOf(id: NodeId): number;
  originOf(id: NodeId): NodeId;
  expansionOf(id: NodeId): ExpansionId;

  readonly importCount: number;
  readonly exportCount: number;
  readonly declCount: number;
  readonly bindCount: number;
  getImport(index: number): ImportRecord;
  getExport(index: number): ExportRecord;
  getDecl(index: number): DeclRecord;
  getBind(id: BindingId): BindRecord;
  resolveDefKey(ref: DefRef): DefKey;
}

// Readers take the words of a side table directly (the Int32Array view of a TreeSeg, the live array of a WorkSeg), not the `*Words` getters:
// in a WorkSeg those are snapshots for sealing and copy the whole table each time. Both stores share the reading code through a function
// that returns a word, so that each call site sees one kind of storage: compiled natively, a parameter typed `ArrayLike<number>` or
// `number[] | Int32Array` misreads the elements of an Int32Array (a known defect of the compiler).
type Words = (i: number) => number;

function readImportFrom(strings: ReadonlyStringTable, words: Words, index: number): ImportRecord {
  const base = index * IMPORT_STRIDE;
  const mod = strings.get(asStrId(words(base))) as ModuleKey;
  const path = strings.get(asStrId(words(base + 1)));
  return {
    moduleKey: mod,
    declPath: path,
    defKey: makeDefKey(mod, path),
    kind: words(base + 2),
    localTypeId: asLocalTypeId(words(base + 3)),
  };
}

function readExportFrom(strings: ReadonlyStringTable, words: Words, index: number): ExportRecord {
  const base = index * EXPORT_STRIDE;
  const exportName = strings.get(asStrId(words(base)));
  const targetDef = asDefRef(words(base + 1));
  const reModStr = asStrId(words(base + 2));
  const flags = words(base + 3);
  return {
    exportName,
    targetDef,
    reexportModule: reModStr === NO_STR ? undefined : (strings.get(reModStr) as ModuleKey),
    flags,
  };
}

function readDeclFrom(strings: ReadonlyStringTable, words: Words, index: number, extra: Int32Array): DeclRecord {
  const base = index * DECL_STRIDE;
  return {
    declPath: strings.get(asStrId(words(base))),
    name: strings.get(asStrId(words(base + 1))),
    kind: words(base + 2),
    typeId: asLocalTypeId(words(base + 3)),
    flags: words(base + 4),
    bodyNode: asNodeId(words(base + 5)),
    ownerDecl: words(base + 6),
    parameterInit: asNodeId(words(base + 7)),
    literalInit: asNodeId(words(base + 8)),
    captureOffset: words(base + 9),
    captureHash: words(base + 9) === 0 ? 0 : extra[words(base + 9)]!,
  };
}

function readBindFrom(strings: ReadonlyStringTable, words: Words, bindCount: number, id: BindingId): BindRecord {
  const idx = id as number;
  if (idx <= 0 || idx > bindCount) throw new RangeError(`BindingId out of bounds: ${idx}/${bindCount}`);
  const base = idx * BIND_STRIDE;
  return {
    name: strings.get(asStrId(words(base))),
    typeId: asLocalTypeId(words(base + 1)),
    kindAndFlags: words(base + 2),
    ownerOrDef: words(base + 3),
  };
}

function resolveDefKeyFrom(moduleKey: ModuleKey, strings: ReadonlyStringTable, importWords: Words, declWords: Words, ref: DefRef): DefKey {
  if (ref === NO_DEF) throw new RangeError("Cannot resolve NO_DEF");
  const idx = defRefIndex(ref);
  if (isImportDefRef(ref)) {
    const base = idx * IMPORT_STRIDE;
    return makeDefKey(strings.get(asStrId(importWords(base))) as ModuleKey, strings.get(asStrId(importWords(base + 1))));
  }
  return makeDefKey(moduleKey, strings.get(asStrId(declWords(idx * DECL_STRIDE))));
}

// ---- 5. TreeSeg, sealed and read-only ----

/** Build inputs in the TIR only. They never enter the program’s string table. */
export interface NativeBinding {
  readonly platform?: string | undefined;
  readonly module?: string | undefined;
  readonly kind?: string | undefined;
  readonly requires: Readonly<Record<string, readonly string[]>>;
}

export interface TreeSegInit {
  readonly stage: TreeStage;
  readonly moduleKey: ModuleKey;
  readonly hasMacroCalls: boolean;
  readonly backingBuf: AlignedBuffer8;
  readonly backingFactory?: ((seg: TreeSeg) => AlignedBuffer8) | undefined;
  readonly typesMemo?: TypeTable | undefined;
  readonly contentHash?: Sha256Hex;
  readonly strings: ReadonlyStringTable;
  readonly importWords: Int32Array;
  readonly exportWords: Int32Array;
  readonly declWords: Int32Array;
  readonly roots: Int32Array;
  readonly typeWords: Int32Array;
  readonly bindWords: Int32Array;
  readonly nodes: Int32Array;
  readonly extra: Int32Array;
  readonly pos: Uint32Array;
  readonly origin: Int32Array;
  readonly lineStarts: Uint32Array | undefined;
  readonly expansionWords: Int32Array;
  /** SEC_PARAMS (HIR segments only): see declParamsOf */
  readonly paramWords?: Int32Array | undefined;
  /** SEC_COLLECTIONS: see readCollections */
  readonly collectionWords?: Int32Array | undefined;
  readonly native?: NativeBinding | undefined;
}

/** A macro's structured collection entry (ctx.emitCollection). */
export interface CollectionEntry {
  readonly namespace: string;
  readonly key: string;
  readonly payload: string;
}

/** The entries of SEC_COLLECTIONS: [namespaceStr, keyStr, payloadStr], in the order they were emitted. */
export function readCollections(words: Int32Array | undefined, strings: ReadonlyStringTable): CollectionEntry[] {
  const out: CollectionEntry[] = [];
  if (words === undefined) return out;
  for (let i = 0; i + 2 < words.length; i += 3) {
    out.push({
      namespace: strings.get(asStrId(words[i]!)),
      key: strings.get(asStrId(words[i + 1]!)),
      payload: strings.get(asStrId(words[i + 2]!)),
    });
  }
  return out;
}

/**
 * Reads SEC_PARAMS: the bindings of the parameters of declaration i, in order. undefined for a segment without the table (TIR), empty for what is no function.
 */
export function readDeclParams(words: Int32Array | undefined, declCount: number, declIndex: number): BindingId[] | undefined {
  if (words === undefined || words.length < declCount + 1) return undefined;
  if (declIndex < 0 || declIndex >= declCount) throw new RangeError(`decl index out of bounds: ${declIndex}/${declCount}`);
  const base = declCount + 1;
  const out: BindingId[] = [];
  for (let k = words[declIndex]!; k < words[declIndex + 1]!; k++) out.push(asBindingId(words[base + k]!));
  return out;
}

function nodeWord(buf: Int32Array, count: number, id: NodeId, slot: number): number {
  return id > 0 && id < count ? buf[(id << 2) + slot]! : 0;
}

function nodeKind(buf: Int32Array, count: number, id: NodeId): NodeKind | typeof NK_NONE {
  const kind = unpackKind(nodeWord(buf, count, id, 0));
  return isValidNodeKind(kind) ? kind : NK_NONE;
}

function checkedNode<K extends NodeKind>(seg: ReadableSeg, id: NodeId, kind: K): NodeOf<K> {
  if (!seg.is(id, kind)) {
    const actual = seg.kindOf(id);
    const actualName = isValidNodeKind(actual) ? schemaOf(actual).name : "NK_NONE";
    throw new TypeError(`Expected node #${id} to be ${schemaOf(kind).name}, got ${actualName}`);
  }
  return id;
}

export class TreeSeg implements ReadableSeg {
  readonly stage: TreeStage;
  readonly moduleKey: ModuleKey;
  private contentHashMemo: Sha256Hex | undefined;
  readonly hasMacroCalls: boolean;
  readonly nodeCount: number;
  readonly nodes: Int32Array;
  readonly extra: Int32Array;
  readonly pos: Uint32Array;
  readonly origin: Int32Array;
  readonly roots: Int32Array;
  readonly strings: ReadonlyStringTable;
  readonly importWords: Int32Array;
  readonly exportWords: Int32Array;
  readonly declWords: Int32Array;
  readonly bindWords: Int32Array;
  readonly typeWords: Int32Array;
  readonly lineStarts: Uint32Array | undefined;
  readonly expansionWords: Int32Array;
  readonly paramWords: Int32Array | undefined;
  readonly collectionWords: Int32Array | undefined;
  readonly native: NativeBinding | undefined;
  private backingBuf: AlignedBuffer8;
  private backingFactory: ((seg: TreeSeg) => AlignedBuffer8) | undefined;
  private typesMemo: TypeTable | undefined;

  constructor(init: TreeSegInit) {
    this.stage = init.stage;
    this.moduleKey = init.moduleKey;
    this.hasMacroCalls = init.hasMacroCalls;
    this.backingBuf = init.backingBuf;
    this.backingFactory = init.backingFactory;
    this.contentHashMemo = init.contentHash;
    this.strings = init.strings;
    this.importWords = init.importWords;
    this.exportWords = init.exportWords;
    this.declWords = init.declWords;
    this.roots = init.roots;
    this.typeWords = init.typeWords;
    this.bindWords = init.bindWords;
    this.nodes = init.nodes;
    this.nodeCount = init.nodes.length >>> 2;
    this.extra = init.extra;
    this.pos = init.pos;
    this.origin = init.origin;
    this.lineStarts = init.lineStarts;
    this.expansionWords = init.expansionWords;
    this.paramWords = init.paramWords;
    this.collectionWords = init.collectionWords;
    this.native = init.native;
    this.typesMemo = init.typesMemo;
  }

  /** Structured entries of macros (SEC_COLLECTIONS), in the order they were emitted */
  collections(): CollectionEntry[] {
    return readCollections(this.collectionWords, this.strings);
  }

  /**
   * A view with other roots that shares all nodes, strings, types and side tables. It is encoded with `serializeBacking` only when somebody
   * reads `backing()` to send it to another process.
   */
  withRoots(roots: readonly NodeId[], serializeBacking?: (seg: TreeSeg) => AlignedBuffer8): TreeSeg {
    if (roots.length === this.roots.length) {
      let same = true;
      for (let i = 0; i < roots.length; i++) {
        if (roots[i] !== this.roots[i]) {
          same = false;
          break;
        }
      }
      if (same) return this;
    }
    return new TreeSeg({
      stage: this.stage,
      moduleKey: this.moduleKey,
      hasMacroCalls: this.hasMacroCalls,
      backingBuf: this.backingBuf,
      backingFactory: serializeBacking,
      strings: this.strings,
      importWords: this.importWords,
      exportWords: this.exportWords,
      declWords: this.declWords,
      roots: Int32Array.from(roots),
      typeWords: this.typeWords,
      bindWords: this.bindWords,
      nodes: this.nodes,
      extra: this.extra,
      pos: this.pos,
      origin: this.origin,
      lineStarts: this.lineStarts,
      expansionWords: this.expansionWords,
      paramWords: this.paramWords,
      collectionWords: this.collectionWords,
      native: this.native,
      typesMemo: this.typesMemo,
    });
  }

  /**
   * The bindings of the parameters of function declaration declIndex, in order: those of a destructured parameter itself and of the rest
   * parameter are included, `this` is not. Only in HIR; undefined in TIR, where parameters are children of the function node.
   */
  declParamsOf(declIndex: number): BindingId[] | undefined {
    return readDeclParams(this.paramWords, this.declCount, declIndex);
  }

  /** Node differences under identical non-type operand tables. Callers compare local types separately. */
  changedNodes(previous: TreeSeg): NodeId[] | undefined {
    const equal = (a: Int32Array | undefined, b: Int32Array | undefined) =>
      a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]));
    if (this.moduleKey !== previous.moduleKey || this.nodeCount !== previous.nodeCount ||
        !equal(this.roots, previous.roots) || !equal(this.extra, previous.extra) ||
        !equal(this.bindWords, previous.bindWords) || !equal(this.declWords, previous.declWords) ||
        !equal(this.paramWords, previous.paramWords) || !equal(this.importWords, previous.importWords) ||
        !equal(this.exportWords, previous.exportWords) ||
        this.strings.count !== previous.strings.count) return undefined;
    for (let i = 0; i < this.strings.count; i++) {
      if (this.strings.get(asStrId(i)) !== previous.strings.get(asStrId(i))) return undefined;
    }
    const changed: NodeId[] = [];
    for (let i = 0; i < this.nodes.length; i += 4) {
      if (this.nodes[i] !== previous.nodes[i] || this.nodes[i+1] !== previous.nodes[i+1] ||
          this.nodes[i+2] !== previous.nodes[i+2] || this.nodes[i+3] !== previous.nodes[i+3]) changed.push(asNodeId(i >>> 2));
    }
    return changed;
  }

  get contentHash(): Sha256Hex {
    if (this.contentHashMemo === undefined) {
      const b = this.backing();
      this.contentHashMemo = sha256Bytes(viewUint8(b, 0, b.byteLength));
    }
    return this.contentHashMemo;
  }

  extraAt(index: number): number {
    return this.extra[index]!;
  }

  backing(): AlignedBuffer8 {
    if (this.backingFactory !== undefined) {
      const make = this.backingFactory;
      this.backingFactory = undefined;
      this.backingBuf = make(this);
    }
    return this.backingBuf;
  }

  /** The type table, decoded from SEC_TYPES when first read and kept (verifyHirSeg, b1-assemble and m1-lower-hir of the same process share it) */
  get types(): TypeTable {
    if (this.typesMemo === undefined) {
      this.typesMemo = this.typeWords.length > 0 ? TypeTable.fromWords(this.typeWords, (s) => this.strings.get(s)) : new TypeTable();
    }
    return this.typesMemo;
  }

  /** For compactWorkSeg: keeps the live table that was just encoded into this segment, which saves decoding it (the caller freezes it first). */
  rememberTypes(table: TypeTable): void {
    this.typesMemo = table;
  }

  get importCount(): number {
    return this.importWords.length >>> 2;
  }

  get exportCount(): number {
    return this.exportWords.length >>> 2;
  }

  get declCount(): number {
    return (this.declWords.length / DECL_STRIDE) | 0;
  }

  get bindCount(): number {
    const rows = this.bindWords.length >>> 2;
    return rows > 0 ? rows - 1 : 0;
  }

  is(id: NodeId, kind: NodeKind): boolean { return unpackKind(nodeWord(this.nodes, this.nodeCount, id, 0)) === kind; }
  at<K extends NodeKind>(id: NodeId, kind: K): NodeOf<K> { return checkedNode(this, id, kind); }
  kindOf(id: NodeId): NodeKind | typeof NK_NONE { return nodeKind(this.nodes, this.nodeCount, id); }
  flagsOf(id: NodeId): number { return unpackFlags(nodeWord(this.nodes, this.nodeCount, id, 0)); }
  typeOf(id: NodeId): LocalTypeId { return asLocalTypeId(nodeWord(this.nodes, this.nodeCount, id, 1)); }
  slotA(id: NodeId): number { return nodeWord(this.nodes, this.nodeCount, id, 2); }
  slotB(id: NodeId): number { return nodeWord(this.nodes, this.nodeCount, id, 3); }

  posOf(id: NodeId): number {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeCount) return 0;
    return this.pos[idx]!;
  }

  originOf(id: NodeId): NodeId {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeCount) return NO_NODE;
    const raw = this.origin[idx]!;
    if (raw !== 0) return asNodeId(raw);
    return this.stage === "tir" ? id : NO_NODE;
  }

  expansionOf(id: NodeId): ExpansionId {
    const words = this.expansionWords;
    const pairCount = words.length >>> 1;
    if (pairCount === 0) return NO_EXPANSION;
    const target = id as number;
    let lo = 0;
    let hi = pairCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const key = words[mid << 1]!;
      if (key === target) return asExpansionId(words[(mid << 1) + 1]!);
      if (key < target) lo = mid + 1;
      else hi = mid - 1;
    }
    return NO_EXPANSION;
  }

  getImport(index: number): ImportRecord {
    const w = this.importWords;
    return readImportFrom(this.strings, (i) => w[i]!, index);
  }

  getExport(index: number): ExportRecord {
    const w = this.exportWords;
    return readExportFrom(this.strings, (i) => w[i]!, index);
  }

  getDecl(index: number): DeclRecord {
    const w = this.declWords;
    return readDeclFrom(this.strings, (i) => w[i]!, index, this.extra);
  }

  getBind(id: BindingId): BindRecord {
    const w = this.bindWords;
    return readBindFrom(this.strings, (i) => w[i]!, this.bindCount, id);
  }

  resolveDefKey(ref: DefRef): DefKey {
    const iw = this.importWords;
    const dw = this.declWords;
    return resolveDefKeyFrom(this.moduleKey, this.strings, (i) => iw[i]!, (i) => dw[i]!, ref);
  }
}

// ---- 6. WorkSeg, mutable: edits in place and reuses holes ----

function growUint32(buf: Uint32Array, minCap: number): Uint32Array {
  let cap = buf.length === 0 ? 16 : buf.length;
  while (cap < minCap) cap <<= 1;
  const next = new Uint32Array(cap);
  next.set(buf);
  return next;
}

export class WorkSeg implements ReadableSeg {
  stage: TreeStage;
  readonly moduleKey: ModuleKey;
  hasMacroCalls: boolean;
  readonly strings: WorkStringTable;

  private nodesBuf: Int32Array;
  private posBuf: Uint32Array;
  private originBuf: Int32Array;
  private nodeLen: number;

  private extraBuf: Int32Array;
  private extraLen: number;
  private readonly extraHoles = new Map<number, number[]>();

  private readonly importList: number[] = [];
  /** Declaration index -> bindings of its parameters (compactWorkSeg writes them as SEC_PARAMS) */
  private readonly declParamLists = new Map<number, BindingId[]>();
  /** The triples of SEC_COLLECTIONS (from ctx.emitCollection of macros) */
  private readonly collectionList: number[] = [];
  private readonly importIndexByKey = new Map<DefKey, number>();
  private readonly defKeyMemo = new Map<DefRef, DefKey>();
  private readonly exportList: number[] = [];
  private readonly declList: number[] = [];
  private readonly bindList: number[] = [0, 0, 0, 0]; // row 0 is NO_BIND
  private readonly rootList: NodeId[] = [];
  /** Module-prologue statements at the head of rootList (TirEditor.prologueConst): their count and bindings by content key */
  private prologueLen = 0;
  private readonly prologueKeys = new Map<string, BindingId>();
  /** Counts changes of the side tables (roots / imports / exports / decls / binds): the `*Words` snapshots are valid for one value */
  private sideRev = 0;
  private readonly snaps: (Int32Array | undefined)[] = [undefined, undefined, undefined, undefined, undefined];
  private readonly snapRevs: number[] = [-1, -1, -1, -1, -1];

  private typeWordsBuf: Int32Array;
  /** The live type table: decoded from typeWordsBuf when `types` is first read, t2..t6 intern into it, typeWords encodes it again when needed */
  private liveTypes: TypeTable | undefined;
  private liveTypesRev = -1;
  private lineStartsBuf: Uint32Array | undefined;
  private readonly expansionMap = new Map<NodeId, ExpansionId>();

  private curPos = 0;
  private curOrigin: NodeId = NO_NODE;
  private curExpansion: ExpansionId = NO_EXPANSION;

  private constructor(
    moduleKey: ModuleKey,
    stage: TreeStage,
    hasMacroCalls: boolean,
    strings: WorkStringTable,
    nodesBuf: Int32Array,
    posBuf: Uint32Array,
    originBuf: Int32Array,
    nodeLen: number,
    extraBuf: Int32Array,
    extraLen: number,
    typeWordsBuf: Int32Array,
  ) {
    this.moduleKey = moduleKey;
    this.stage = stage;
    this.hasMacroCalls = hasMacroCalls;
    this.strings = strings;
    this.nodesBuf = nodesBuf;
    this.posBuf = posBuf;
    this.originBuf = originBuf;
    this.nodeLen = nodeLen;
    this.extraBuf = extraBuf;
    this.extraLen = extraLen;
    this.typeWordsBuf = typeWordsBuf;
  }

  static createEmpty(moduleKey: ModuleKey, stage: TreeStage = "tir"): WorkSeg {
    const strings = new WorkStringTable();
    strings.intern(moduleKey);
    return new WorkSeg(
      moduleKey,
      stage,
      false,
      strings,
      new Int32Array(64),
      new Uint32Array(16),
      new Int32Array(16),
      1, // slot 0 is always NO_NODE
      new Int32Array(64),
      1, // slot 0 is the empty offset
      new Int32Array(0),
    );
  }

  static fromTir(tir: TreeSeg): WorkSeg {
    const strings = WorkStringTable.fromReadonly(tir.strings);
    strings.intern(tir.moduleKey);
    const nCount = Math.max(1, tir.nodeCount);
    const nodesBuf = new Int32Array(Math.max(64, nCount * 4));
    nodesBuf.set(tir.nodes.subarray(0, nCount * 4));
    const posBuf = new Uint32Array(Math.max(16, nCount));
    posBuf.set(tir.pos.subarray(0, nCount));
    const originBuf = new Int32Array(Math.max(16, nCount));
    for (let i = 1; i < nCount; i++) {
      const orig = tir.origin[i] ?? 0;
      originBuf[i] = orig !== 0 ? orig : i;
    }
    const extraSrcLen = tir.extra.length;
    const extraOffsetShift = 1; // slot 0 is reserved: when the source's extra starts at 0, it is copied and shifted, else indices stay
    const extraCap = Math.max(64, extraSrcLen + extraOffsetShift);
    const extraBuf = new Int32Array(extraCap);
    extraBuf.set(tir.extra);
    const extraLen = Math.max(1, extraSrcLen);

    const work = new WorkSeg(
      tir.moduleKey,
      tir.stage,
      tir.hasMacroCalls,
      strings,
      nodesBuf,
      posBuf,
      originBuf,
      nCount,
      extraBuf,
      extraLen,
      new Int32Array(tir.typeWords),
    );

    for (let i = 0; i < tir.importWords.length; i++) work.importList.push(tir.importWords[i]!);
    for (let idx = 0; idx < tir.importCount; idx++) {
      work.importIndexByKey.set(tir.getImport(idx).defKey, idx);
    }
    for (let i = 0; i < tir.exportWords.length; i++) work.exportList.push(tir.exportWords[i]!);
    for (let i = 0; i < tir.declWords.length; i++) work.declList.push(tir.declWords[i]!);
    if (tir.bindWords.length >= BIND_STRIDE) {
      work.bindList.length = 0;
      for (let i = 0; i < tir.bindWords.length; i++) work.bindList.push(tir.bindWords[i]!);
    }
    for (let i = 0; i < tir.roots.length; i++) work.rootList.push(asNodeId(tir.roots[i]!));
    if (tir.lineStarts !== undefined) work.lineStartsBuf = new Uint32Array(tir.lineStarts);
    const expWords = tir.expansionWords;
    for (let i = 0; i + 1 < expWords.length; i += 2) {
      work.expansionMap.set(asNodeId(expWords[i]!), asExpansionId(expWords[i + 1]!));
    }
    const coll = tir.collectionWords;
    if (coll !== undefined) for (let i = 0; i < coll.length; i++) work.collectionList.push(coll[i]!);
    return work;
  }

  /** Adds a structured entry (macros: ctx.emitCollection) */
  addCollection(namespace: string, key: string, payload: string): void {
    this.collectionList.push(this.internStr(namespace), this.internStr(key), this.internStr(payload));
  }

  /** The words of SEC_COLLECTIONS (undefined when there are no entries) */
  get collectionWords(): Int32Array | undefined {
    return this.collectionList.length === 0 ? undefined : Int32Array.from(this.collectionList);
  }

  collections(): CollectionEntry[] {
    return readCollections(this.collectionWords, this.strings);
  }

  get nodeCount(): number {
    return this.nodeLen;
  }

  get nodes(): Int32Array {
    return this.nodesBuf.subarray(0, this.nodeLen << 2);
  }

  get extra(): Int32Array {
    return this.extraBuf.subarray(0, this.extraLen);
  }

  get pos(): Uint32Array {
    return this.posBuf.subarray(0, this.nodeLen);
  }

  get origin(): Int32Array {
    return this.originBuf.subarray(0, this.nodeLen);
  }

  // Int32Array snapshots of the side tables, for sealing and for the word readers of ReadableSeg: cached by sideRev and built again after a
  // change. They are read-only: whoever changes words copies them first (renumbering in hir/wire/wire.ts).
  private snap(list: readonly number[], slot: number): Int32Array {
    const hit = this.snaps[slot];
    if (hit !== undefined && this.snapRevs[slot] === this.sideRev) return hit;
    const arr = Int32Array.from(list);
    this.snaps[slot] = arr;
    this.snapRevs[slot] = this.sideRev;
    return arr;
  }

  get roots(): Int32Array {
    return this.snap(this.rootList, 0);
  }

  get importWords(): Int32Array {
    return this.snap(this.importList, 1);
  }

  get exportWords(): Int32Array {
    return this.snap(this.exportList, 2);
  }

  get declWords(): Int32Array {
    return this.snap(this.declList, 3);
  }

  get bindWords(): Int32Array {
    return this.snap(this.bindList, 4);
  }

  /**
   * The live type table: decoded once, then every pass interns into it directly. Assigning replaces it by another table without encoding.
   */
  get types(): TypeTable {
    if (this.liveTypes === undefined) {
      const words = this.typeWordsBuf;
      this.liveTypes = words.length > 0 ? TypeTable.fromWords(words, (s) => this.strings.get(s)) : new TypeTable();
      this.liveTypesRev = this.liveTypes.revision;
    }
    return this.liveTypes;
  }

  /** The live table if it was decoded or assigned; undefined, without decoding, when `types` was never read */
  decodedTypes(): TypeTable | undefined {
    return this.liveTypes;
  }

  set types(table: TypeTable) {
    if (table === this.liveTypes) return;
    this.liveTypes = table;
    this.liveTypesRev = -1;
  }

  /**
   * The words of SEC_TYPES, encoded again when the live table changed since the last time (toWords throws while a reserved slot is not filled).
   * A table with external strings (flag bit 0) interns its strings into the segment's pool; one with embedded strings (bit 1) keeps them.
   */
  get typeWords(): Int32Array {
    const t = this.liveTypes;
    if (t !== undefined && t.revision !== this.liveTypesRev) {
      if (t.size > 0 || this.typeWordsBuf.length > 0) {
        const cur = this.typeWordsBuf;
        const embedded = cur.length >= 2 && (cur[1]! & 1) !== 0;
        this.typeWordsBuf = embedded ? t.toWords() : t.toWords(this.strings);
      }
      this.liveTypesRev = t.revision;
    }
    return this.typeWordsBuf;
  }

  get lineStarts(): Uint32Array | undefined {
    return this.lineStartsBuf;
  }

  get importCount(): number {
    return this.importList.length >>> 2;
  }

  get exportCount(): number {
    return this.exportList.length >>> 2;
  }

  get declCount(): number {
    return (this.declList.length / DECL_STRIDE) | 0;
  }

  get bindCount(): number {
    return (this.bindList.length >>> 2) - 1;
  }

  // ---- Building and changing the side tables ----

  internStr(text: string): StrId {
    return this.strings.intern(text);
  }

  addImport(targetMod: ModuleKey, declPath: string, kind: number, localTypeId: LocalTypeId = NO_TYPE): DefRef {
    const key = makeDefKey(targetMod, declPath);
    const existing = this.importIndexByKey.get(key);
    if (existing !== undefined) return makeImportDefRef(existing);
    return this.appendImport(targetMod, declPath, kind, localTypeId);
  }

  /** A new row even when another has this key: a row the source wrote names a public export, which may be another declaration. */
  appendImport(targetMod: ModuleKey, declPath: string, kind: number, localTypeId: LocalTypeId = NO_TYPE): DefRef {
    const idx = this.importCount;
    this.sideRev++;
    this.importList.push(this.internStr(targetMod), this.internStr(declPath), kind, localTypeId);
    this.importIndexByKey.set(makeDefKey(targetMod, declPath), idx);
    return makeImportDefRef(idx);
  }

  /**
   * Points import `index` at another declaration (t5-stdbind: a lib global retargeted to its std implementation), keeping
   * its DefRef, so every node that references it follows. The old key stays resolvable to the same index only if no
   * other import has taken it; the new key maps to this index unless another import already has it.
   */
  retargetImport(index: number, targetMod: ModuleKey, declPath: string, kind: number, localTypeId?: LocalTypeId): void {
    if (index < 0 || index >= this.importCount) throw new RangeError(`import index out of bounds: ${index}/${this.importCount}`);
    const base = index * 4;
    const oldKey = makeDefKey(
      this.strings.get(asStrId(this.importList[base]!)) as ModuleKey,
      this.strings.get(asStrId(this.importList[base + 1]!)),
    );
    if (this.importIndexByKey.get(oldKey) === index) this.importIndexByKey.delete(oldKey);
    this.sideRev++;
    this.defKeyMemo.delete(makeImportDefRef(index));
    this.importList[base] = this.internStr(targetMod);
    this.importList[base + 1] = this.internStr(declPath);
    this.importList[base + 2] = kind;
    if (localTypeId !== undefined) this.importList[base + 3] = localTypeId;
    const newKey = makeDefKey(targetMod, declPath);
    if (!this.importIndexByKey.has(newKey)) this.importIndexByKey.set(newKey, index);
  }

  /** Records the bindings of the parameters of function declaration declIndex, in order (t6-classes / t6-closures, when they take the function apart) */
  setDeclParams(declIndex: number, params: readonly BindingId[]): void {
    if (declIndex < 0 || declIndex >= this.declCount) throw new RangeError(`decl index out of bounds: ${declIndex}/${this.declCount}`);
    this.declParamLists.set(declIndex, params.slice());
  }

  /** The words of SEC_PARAMS (undefined when no declaration has a list) */
  get paramWords(): Int32Array | undefined {
    if (this.declParamLists.size === 0) return undefined;
    const n = this.declCount;
    const offs: number[] = [0];
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      const ps = this.declParamLists.get(i);
      if (ps !== undefined) for (let k = 0; k < ps.length; k++) ids.push(ps[k] as number);
      offs.push(ids.length);
    }
    return Int32Array.from([...offs, ...ids]);
  }

  addExport(exportName: string, targetDef: DefRef, reexportMod?: ModuleKey, flags = 0): number {
    const idx = this.exportCount;
    const reModStr = reexportMod === undefined ? NO_STR : this.internStr(reexportMod);
    this.sideRev++;
    this.exportList.push(this.internStr(exportName), targetDef, reModStr, flags);
    return idx;
  }

  addDecl(
    declPath: string,
    name: string,
    kind: number,
    typeId: LocalTypeId = NO_TYPE,
    flags = 0,
    bodyNode: NodeId = NO_NODE,
    ownerDecl: number = NO_OWNER_DECL,
  ): DefRef {
    const idx = this.declCount;
    if (ownerDecl < NO_OWNER_DECL || ownerDecl >= idx) throw new RangeError(`ownerDecl out of bounds: ${ownerDecl}/${idx}`);
    this.sideRev++;
    this.declList.push(this.internStr(declPath), this.internStr(name), kind, typeId, flags, bodyNode, ownerDecl, NO_NODE, NO_NODE, 0);
    return makeLocalDefRef(idx);
  }

  setDeclParameterInit(ref: DefRef, node: NodeId): void {
    this.sideRev++;
    this.declList[defRefIndex(ref) * DECL_STRIDE + 7] = node;
  }

  setDeclLiteralInit(ref: DefRef, literal: NodeId): void {
    const index = defRefIndex(ref);
    if (!isLocalDefRef(ref) || index < 0 || index >= this.declCount || (this.getDecl(index).kind !== DECL_GLOBAL && this.getDecl(index).kind !== DECL_FIELD)) {
      throw new RangeError(`literal initializer requires a local global or field declaration: ${ref}`);
    }
    this.sideRev++;
    this.declList[index * DECL_STRIDE + 8] = literal;
  }

  setDeclCaptures(ref: DefRef, hash: number, words: readonly number[]): void {
    if (!isLocalDefRef(ref)) throw new RangeError(`captureHash requires a local DefRef: ${ref}`);
    const index = defRefIndex(ref);
    if (index < 0 || index >= this.declCount) throw new RangeError(`decl index out of bounds: ${index}/${this.declCount}`);
    this.sideRev++;
    const offset = words.length === 0 ? 0 : this.allocExtra(words.length + 2);
    if (offset !== 0) {
      this.writeExtraAt(offset, hash);
      this.writeExtraAt(offset + 1, words.length);
      this.extraBuf.set(words, offset + 2);
    }
    this.declList[index * DECL_STRIDE + 9] = offset;
  }

  /** Adds flags to declaration declIndex (facts t6 finds on the final HIR, such as DECL_FLAG_DEFINITELY_INIT) */
  orDeclFlags(declIndex: number, flags: number): void {
    if (declIndex < 0 || declIndex >= this.declCount) throw new RangeError(`decl index out of bounds: ${declIndex}/${this.declCount}`);
    this.sideRev++;
    const at = declIndex * DECL_STRIDE + 4;
    this.declList[at] = this.declList[at]! | flags;
  }

  setDeclBody(ref: DefRef, bodyNode: NodeId): void {
    if (!isLocalDefRef(ref)) throw new RangeError(`setDeclBody requires local DefRef, got ${ref}`);
    const idx = defRefIndex(ref);
    if (idx < 0 || idx >= this.declCount) throw new RangeError(`Decl index out of bounds: ${idx}`);
    this.sideRev++;
    this.declList[idx * DECL_STRIDE + 5] = bodyNode;
  }

  allocTemp(prefix: string, seq: number, typeId: LocalTypeId, flags: number = BIND_TEMP) {
    const name = `$${prefix}${seq}`;
    return { bind: this.addBind(name, typeId, flags), nameStr: this.internStr(name), typeId };
  }

  addBind(name: string, typeId: LocalTypeId = NO_TYPE, kindAndFlags: number = BIND_LET, ownerOrDef = 0): BindingId {
    const id = asBindingId(this.bindCount + 1);
    this.sideRev++;
    this.bindList.push(this.internStr(name), typeId, kindAndFlags, ownerOrDef);
    return id;
  }

  setBindFlags(id: BindingId, kindAndFlags: number): void {
    const idx = id as number;
    if (idx <= 0 || idx > this.bindCount) throw new RangeError(`BindingId out of bounds: ${idx}`);
    this.sideRev++;
    this.bindList[idx * BIND_STRIDE + 2] = kindAndFlags;
  }

  /** Replaces the type table by given SEC_TYPES words (test fixtures, external macros); the live table is dropped and decoded again when read */
  setTypeWords(words: Int32Array): void {
    this.typeWordsBuf = new Int32Array(words);
    this.liveTypes = undefined;
    this.liveTypesRev = -1;
  }

  setLineStarts(lines: Uint32Array | undefined): void {
    this.lineStartsBuf = lines === undefined ? undefined : new Uint32Array(lines);
  }

  addRoot(id: NodeId): void {
    this.sideRev++;
    this.rootList.push(id);
  }

  /**
   * Insert a module-prologue statement: after the earlier prologue statements, before the module's own top-level statements
   * (so it is evaluated in <module_init> before any of them).
   */
  insertPrologueRoot(id: NodeId): void {
    this.sideRev++;
    this.rootList.splice(this.prologueLen++, 0, id);
  }

  /** The binding a prologue statement with content key `key` declared in this module, if any. */
  prologueBinding(key: string): BindingId | undefined {
    return this.prologueKeys.get(key);
  }

  setPrologueBinding(key: string, bind: BindingId): void {
    this.prologueKeys.set(key, bind);
  }

  setRoots(ids: ArrayLike<NodeId>): void {
    this.sideRev++;
    this.prologueLen = 0;
    this.rootList.length = 0;
    for (let i = 0; i < ids.length; i++) this.rootList.push(ids[i]!);
  }

  rootCount(): number {
    return this.rootList.length;
  }

  rootAt(index: number): NodeId {
    return this.rootList[index] ?? NO_NODE;
  }

  // ---- Context that new nodes inherit (pos / origin / ExpansionId) ----

  withOrigin<T>(originNode: NodeId, fn: () => T): T {
    const prevPos = this.curPos;
    const prevOrig = this.curOrigin;
    this.curPos = this.posOf(originNode);
    const traced = this.originOf(originNode);
    this.curOrigin = traced !== NO_NODE ? traced : originNode;
    try {
      return fn();
    } finally {
      this.curPos = prevPos;
      this.curOrigin = prevOrig;
    }
  }

  withPosOrigin<T>(pos: number, origin: NodeId, fn: () => T): T {
    const prevPos = this.curPos;
    const prevOrig = this.curOrigin;
    this.curPos = pos >>> 0;
    this.curOrigin = origin;
    try {
      return fn();
    } finally {
      this.curPos = prevPos;
      this.curOrigin = prevOrig;
    }
  }

  withExpansion<T>(expId: ExpansionId, fn: () => T): T {
    const prevExp = this.curExpansion;
    this.curExpansion = expId;
    try {
      return fn();
    } finally {
      this.curExpansion = prevExp;
    }
  }

  setNodeExpansion(id: NodeId, expId: ExpansionId): void {
    if (expId === NO_EXPANSION) this.expansionMap.delete(id);
    else this.expansionMap.set(id, expId);
  }

  // ---- Allocation in the extra pool, with reuse of holes ----

  allocExtra(len: number): ExtraOffset {
    if (len <= 0) return asExtraOffset(0);
    const bucket = this.extraHoles.get(len);
    if (bucket !== undefined && bucket.length > 0) {
      return asExtraOffset(bucket.pop()!);
    }
    const off = this.extraLen;
    const nextLen = off + len;
    if (nextLen > this.extraBuf.length) {
      this.extraBuf = growI32(this.extraBuf, nextLen, 16);
    }
    this.extraLen = nextLen;
    return asExtraOffset(off);
  }

  releaseExtra(off: ExtraOffset, len: number): void {
    const start = off as number;
    if (start <= 0 || len <= 0) return;
    this.extraBuf.fill(0, start, start + len);
    pushTo(this.extraHoles, len, start);
  }

  extraAt(index: number): number {
    return this.extraBuf[index] ?? 0;
  }

  writeExtraAt(index: number, value: number): void {
    if (index < 0 || index >= this.extraLen) throw new RangeError(`extra index out of bounds: ${index}/${this.extraLen}`);
    this.extraBuf[index] = value | 0;
  }

  private releaseNodeExtraIfAny(id: NodeId): void {
    const kind = this.kindOf(id);
    if (kind === NK_NONE) return;
    const entry = schemaOf(kind);
    const a = this.slotA(id);
    const b = this.slotB(id);
    if (entry.shape === SH_SLICE) {
      if (b > 0 && a > 0) this.releaseExtra(asExtraOffset(a), b);
    } else if (b > 0) {
      const header = entry.headerWords;
      const start = b + header;
      const size = header === 0 ? entry.structLen : header === 1 ? 1 + this.extraAt(b)
        : header + this.extraAt(start - 2) + this.extraAt(start - 1);
      if (size > 0) this.releaseExtra(asExtraOffset(b), size);
    }
  }

  // ---- Appending, overwriting and freeing 16-byte nodes ----

  allocNode(kind: NodeKind, flags: number, typeId: LocalTypeId, a: number, b: number): NodeId {
    const id = this.nodeLen;
    const nextLen = id + 1;
    if ((nextLen << 2) > this.nodesBuf.length) {
      this.nodesBuf = growI32(this.nodesBuf, nextLen << 2, 16);
    }
    if (nextLen > this.posBuf.length) {
      this.posBuf = growUint32(this.posBuf, nextLen);
    }
    if (nextLen > this.originBuf.length) {
      this.originBuf = growI32(this.originBuf, nextLen, 16);
    }
    this.nodeLen = nextLen;
    const base = id << 2;
    this.nodesBuf[base] = packKindFlags(kind, flags);
    this.nodesBuf[base + 1] = typeId;
    this.nodesBuf[base + 2] = a | 0;
    this.nodesBuf[base + 3] = b | 0;
    this.posBuf[id] = this.curPos;
    this.originBuf[id] = this.curOrigin;
    const nodeId = asNodeId(id);
    if (this.curExpansion !== NO_EXPANSION) {
      this.expansionMap.set(nodeId, this.curExpansion);
    }
    return nodeId;
  }

  rewriteNode(id: NodeId, kind: NodeKind, flags: number, typeId: LocalTypeId, a: number, b: number): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) throw new RangeError(`NodeId out of bounds: ${idx}/${this.nodeLen}`);
    this.releaseNodeExtraIfAny(id);
    const base = idx << 2;
    this.nodesBuf[base] = packKindFlags(kind, flags);
    this.nodesBuf[base + 1] = typeId;
    this.nodesBuf[base + 2] = a | 0;
    this.nodesBuf[base + 3] = b | 0;
    if (this.curExpansion !== NO_EXPANSION) {
      this.expansionMap.set(id, this.curExpansion);
    }
  }

  /** Sets the children of an SH_SLICE or SH_HEAD_SLICE node: in place when they fit, else the old range is freed and a new one allocated */
  replaceSliceNodes(id: NodeId, items: ArrayLike<NodeId>): void {
    const kind = this.kindOf(id);
    if (kind === NK_NONE) throw new RangeError(`Cannot replaceSliceNodes on freed node #${id}`);
    const entry = schemaOf(kind);
    const base = (id as number) << 2;
    const newLen = items.length;
    if (entry.shape === SH_SLICE) {
      const oldOff = this.nodesBuf[base + 2]!;
      const oldLen = this.nodesBuf[base + 3]!;
      if (newLen === 0) {
        if (oldOff > 0 && oldLen > 0) this.releaseExtra(asExtraOffset(oldOff), oldLen);
        this.nodesBuf[base + 2] = 0;
        this.nodesBuf[base + 3] = 0;
        return;
      }
      if (oldOff > 0 && newLen <= oldLen) {
        for (let i = 0; i < newLen; i++) this.extraBuf[oldOff + i] = items[i]!;
        if (newLen < oldLen) this.releaseExtra(asExtraOffset(oldOff + newLen), oldLen - newLen);
        this.nodesBuf[base + 3] = newLen;
        return;
      }
      if (oldOff > 0 && oldLen > 0) this.releaseExtra(asExtraOffset(oldOff), oldLen);
      const nextOff = this.allocExtra(newLen) as number;
      for (let i = 0; i < newLen; i++) this.extraBuf[nextOff + i] = items[i]!;
      this.nodesBuf[base + 2] = nextOff;
      this.nodesBuf[base + 3] = newLen;
      return;
    }
    if (entry.shape === SH_HEAD_SLICE) {
      const oldOff = this.nodesBuf[base + 3]!;
      const oldLen = oldOff > 0 ? this.extraBuf[oldOff]! : 0;
      if (oldOff > 0 && newLen <= oldLen) {
        this.extraBuf[oldOff] = newLen;
        for (let i = 0; i < newLen; i++) this.extraBuf[oldOff + 1 + i] = items[i]!;
        if (newLen < oldLen) this.releaseExtra(asExtraOffset(oldOff + 1 + newLen), oldLen - newLen);
        return;
      }
      if (oldOff > 0) this.releaseExtra(asExtraOffset(oldOff), 1 + oldLen);
      const nextOff = this.allocExtra(1 + newLen) as number;
      this.extraBuf[nextOff] = newLen;
      for (let i = 0; i < newLen; i++) this.extraBuf[nextOff + 1 + i] = items[i]!;
      this.nodesBuf[base + 3] = nextOff;
      return;
    }
    throw new TypeError(`Node #${id} (${entry.name}) is not SH_SLICE or SH_HEAD_SLICE`);
  }

  setKindFlags(id: NodeId, kind: NodeKind, flags: number): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) throw new RangeError(`NodeId out of bounds: ${idx}`);
    this.nodesBuf[idx << 2] = packKindFlags(kind, flags);
  }

  setFlags(id: NodeId, flags: number): void {
    const kind = this.kindOf(id);
    if (kind === NK_NONE) throw new RangeError(`Cannot setFlags on freed node #${id}`);
    this.nodesBuf[(id as number) << 2] = packKindFlags(kind, flags);
  }

  setType(id: NodeId, typeId: LocalTypeId): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) throw new RangeError(`NodeId out of bounds: ${idx}`);
    this.nodesBuf[(idx << 2) + 1] = typeId;
  }

  setSlotA(id: NodeId, a: number): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) throw new RangeError(`NodeId out of bounds: ${idx}`);
    this.nodesBuf[(idx << 2) + 2] = a | 0;
  }

  setSlotB(id: NodeId, b: number): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) throw new RangeError(`NodeId out of bounds: ${idx}`);
    this.nodesBuf[(idx << 2) + 3] = b | 0;
  }

  freeNode(id: NodeId): void {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) return;
    this.releaseNodeExtraIfAny(id);
    const base = idx << 2;
    this.nodesBuf[base] = 0;
    this.nodesBuf[base + 1] = 0;
    this.nodesBuf[base + 2] = 0;
    this.nodesBuf[base + 3] = 0;
    this.expansionMap.delete(id);
  }

  // ---- Queries of ReadableSeg ----

  is(id: NodeId, kind: NodeKind): boolean { return unpackKind(nodeWord(this.nodesBuf, this.nodeLen, id, 0)) === kind; }
  at<K extends NodeKind>(id: NodeId, kind: K): NodeOf<K> { return checkedNode(this, id, kind); }
  kindOf(id: NodeId): NodeKind | typeof NK_NONE { return nodeKind(this.nodesBuf, this.nodeLen, id); }
  flagsOf(id: NodeId): number { return unpackFlags(nodeWord(this.nodesBuf, this.nodeLen, id, 0)); }
  typeOf(id: NodeId): LocalTypeId { return asLocalTypeId(nodeWord(this.nodesBuf, this.nodeLen, id, 1)); }
  slotA(id: NodeId): number { return nodeWord(this.nodesBuf, this.nodeLen, id, 2); }
  slotB(id: NodeId): number { return nodeWord(this.nodesBuf, this.nodeLen, id, 3); }

  posOf(id: NodeId): number {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) return 0;
    return this.posBuf[idx]!;
  }

  originOf(id: NodeId): NodeId {
    const idx = id as number;
    if (idx <= 0 || idx >= this.nodeLen) return NO_NODE;
    return asNodeId(this.originBuf[idx]!);
  }

  expansionOf(id: NodeId): ExpansionId {
    return this.expansionMap.get(id) ?? NO_EXPANSION;
  }

  getImport(index: number): ImportRecord {
    const w = this.importList;
    return readImportFrom(this.strings, (i) => w[i]!, index);
  }

  getExport(index: number): ExportRecord {
    const w = this.exportList;
    return readExportFrom(this.strings, (i) => w[i]!, index);
  }

  getDecl(index: number): DeclRecord {
    const w = this.declList;
    return readDeclFrom(this.strings, (i) => w[i]!, index, this.extra);
  }

  getBind(id: BindingId): BindRecord {
    const w = this.bindList;
    return readBindFrom(this.strings, (i) => w[i]!, this.bindCount, id);
  }

  resolveDefKey(ref: DefRef): DefKey {
    const cached = this.defKeyMemo.get(ref);
    if (cached !== undefined) return cached;
    const iw = this.importList;
    const dw = this.declList;
    const key = resolveDefKeyFrom(this.moduleKey, this.strings, (i) => iw[i]!, (i) => dw[i]!, ref);
    this.defKeyMemo.set(ref, key);
    return key;
  }
}
