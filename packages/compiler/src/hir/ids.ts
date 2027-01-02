// Basic IDs, aligned shared buffers and constants of the binary sections, used by all layers. No mutable module state.

// ---- Branded integer and string IDs (i32 / u32, non-negative or a sentinel of -1; no boxing at run time) ----
// A brand intersects the underlying type with an object type that has only the brand member. lithEmitTir erases it, so
// the value is a plain number or string. The member is a name object, not a name literal: with two brands on one type (ExprId =
// Brand<NodeId, …>) the members intersect to `{ NodeId: true } & { ExprId: true }`, while `"NodeId" & "ExprId"` would reduce the whole
// type to never.

declare const BRAND: unique symbol;
export type Brand<T, Names extends object> = T & { readonly [BRAND]: Names };

/**
 * Index of a TreeSeg node (0 is NO_NODE, nodes start at 1). ExprId / StmtId / PatId are still aliases of NodeId: nothing checks that an
 * expression, a statement or a pattern is meant. Brands of their own need the distinction at about 700 places.
 */
export type NodeId = Brand<number, { readonly NodeId: true }>;
export type ExprId = NodeId;
export type StmtId = NodeId;
export type PatId = NodeId;

/** Index in the type table of a segment (0 is NO_TYPE, types start at 1) */
export type LocalTypeId = Brand<number, { readonly LocalTypeId: true }>;
/** Type number in the program, assigned by b1-assemble. In memory only: never written to TIR, HIR or MIR segments. */
export type ProgramTypeId = Brand<number, { readonly ProgramTypeId: true }>;

/** Index in the string pool of a segment (0 is "") */
export type StrId = Brand<number, { readonly StrId: true }>;
/** Index in the binding table of a segment (0 is NO_BIND) */
export type BindingId = Brand<number, { readonly BindingId: true }>;
/** Reference to a declaration of this segment (SEC_DECLS) or an imported one (SEC_IMPORTS); 0 is NO_DEF */
export type DefRef = Brand<number, { readonly DefRef: true }>;
/** Declaration number in the program, assigned by b1-assemble. In memory only. */
export type GlobalDeclId = Brand<number, { readonly GlobalDeclId: true }>;
/** Start index in the extra pool */
export type ExtraOffset = Brand<number, { readonly ExtraOffset: true }>;
/** Number of a typed macro expansion (0: a node from the checker; > 0: made or rewritten by t2-macro) */
export type ExpansionId = Brand<number, { readonly ExpansionId: true }>;

/** A SHA-256 digest as 64 hexadecimal digits */
export type Sha256Hex = Brand<string, { readonly Sha256Hex: true }>;
/** What a cache key takes in for the version of the compiler that wrote the entry: a digest of its sources, or a fixed text */
export type CompilerCacheVersion = Brand<string, { readonly CompilerCacheVersion: true }> | Sha256Hex;
/** Stable identity of a module: `${pkgName}:${relPath}`, such as "std:array.ts" or "app:src/main.ts" */
export type ModuleKey = Brand<string, { readonly ModuleKey: true }>;
/** Stable key of a declaration across modules: `${moduleKey}#${declPath}` */
export type DefKey = Brand<string, { readonly DefKey: true }>;

export const NO_NODE = 0 as NodeId;
export const NO_TYPE = 0 as LocalTypeId;
export const NO_STR = 0 as StrId;
export const NO_BIND = 0 as BindingId;
export const NO_DEF = 0 as DefRef;
export const NO_EXPANSION = 0 as ExpansionId;

export function asNodeId(n: number): NodeId { return (n | 0) as NodeId; }
export function asExprId(n: number): ExprId { return (n | 0) as ExprId; }
export function asStmtId(n: number): StmtId { return (n | 0) as StmtId; }
export function asLocalTypeId(n: number): LocalTypeId { return (n | 0) as LocalTypeId; }
export function asProgramTypeId(n: number): ProgramTypeId { return (n | 0) as ProgramTypeId; }
export function asStrId(n: number): StrId { return (n | 0) as StrId; }
export function asBindingId(n: number): BindingId { return (n | 0) as BindingId; }
export function asDefRef(n: number): DefRef { return (n | 0) as DefRef; }
export function asGlobalDeclId(n: number): GlobalDeclId { return (n | 0) as GlobalDeclId; }
export function asExtraOffset(n: number): ExtraOffset { return (n | 0) as ExtraOffset; }
export function asExpansionId(n: number): ExpansionId { return (n | 0) as ExpansionId; }
export function asSha256Hex(s: string): Sha256Hex { return s as Sha256Hex; }

export function makeModuleKey(pkg: string, relPath: string): ModuleKey {
  return `${pkg}:${relPath}` as ModuleKey;
}

export function splitModuleKey(key: ModuleKey): { readonly pkg: string; readonly relPath: string } {
  const idx = key.indexOf(":");
  if (idx < 0) return { pkg: "", relPath: key };
  return { pkg: key.slice(0, idx), relPath: key.slice(idx + 1) };
}

/** Of the library, a `lith:*` module included: no code of the program or of a package. */
export const isLibraryModule = (key: ModuleKey): boolean => { const { pkg } = splitModuleKey(key); return pkg === "std" || pkg === "lith"; };

export function makeDefKey(mod: ModuleKey, declPath: string): DefKey {
  return `${mod}#${declPath}` as DefKey;
}

export function splitDefKey(key: DefKey): { readonly moduleKey: ModuleKey; readonly declPath: string } {
  const idx = key.indexOf("#");
  if (idx < 0) return { moduleKey: key as unknown as ModuleKey, declPath: "" };
  return { moduleKey: key.slice(0, idx) as ModuleKey, declPath: key.slice(idx + 1) };
}

/**
 * Property key of a member named by a well-known symbol: `@\x01<name>` (`Symbol.iterator` is `@\x01iterator`).
 */
export const WELLKNOWN_KEY_PREFIX = "@\x01";
/**
 * Property key of a member of the library that its class marks with `@internal` (lith:internal:core): `@\x02<name>`. Compiled code that
 * sees the declaration uses this key. A program that writes such a key as a literal is refused (isReservedKey); one that computes it finds
 * no member, because no row of a type has the key.
 */
export const INTERNAL_KEY_PREFIX = "@\x02";
export const isInternalKey = (key: string): boolean => key.startsWith(INTERNAL_KEY_PREFIX);
/** The key of a property of the compiler's own, which a string of a program must not name. */
export const isReservedKey = (key: string): boolean => key.startsWith(WELLKNOWN_KEY_PREFIX) || isInternalKey(key);

// ---- 8-byte aligned buffers and views that Workers share without copying (SharedArrayBuffer) ----

export interface AlignedBuffer8 {
  readonly buffer: ArrayBuffer | SharedArrayBuffer;
  readonly byteOffset: number;
  readonly byteLength: number;
}

export function alignUp8(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0 || n > 0xfffffff8) throw new RangeError("wire length overflow");
  return Math.ceil(n / 8) * 8;
}

export function isSharedBuffer(buf: ArrayBuffer | SharedArrayBuffer): boolean {
  return typeof SharedArrayBuffer !== "undefined" && buf instanceof SharedArrayBuffer;
}

export function allocAligned8(byteLength: number, shared = false): AlignedBuffer8 {
  const canShare = shared && typeof SharedArrayBuffer !== "undefined";
  const buffer = canShare ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength);
  return { buffer, byteOffset: 0, byteLength };
}

function absolute(buf: AlignedBuffer8, off: number, size: number): number {
  if (!Number.isSafeInteger(buf.byteOffset) || buf.byteOffset < 0 || buf.byteOffset % 8 !== 0 ||
      !Number.isSafeInteger(buf.byteLength) || buf.byteLength > 0xffffffff || buf.byteLength > buf.buffer.byteLength - buf.byteOffset ||
      !Number.isSafeInteger(off) || !Number.isSafeInteger(size) || off < 0 || size < 0 || off > buf.byteLength - size) {
    throw new RangeError("invalid aligned wire span");
  }
  return buf.byteOffset + off;
}

export function ensureAligned8(src: Uint8Array, shared = false): AlignedBuffer8 {
  const rawBuf = src.buffer;
  const isSab = isSharedBuffer(rawBuf);
  if (src.byteOffset % 8 === 0 && (!shared || isSab)) {
    return { buffer: rawBuf, byteOffset: src.byteOffset, byteLength: src.byteLength };
  }
  const out = allocAligned8(src.byteLength, shared);
  viewUint8(out, 0, src.byteLength).set(src);
  return out;
}

export function viewUint8(buf: AlignedBuffer8, byteOffset = 0, length?: number): Uint8Array {
  const size = length ?? buf.byteLength - byteOffset;
  return new Uint8Array(buf.buffer, absolute(buf, byteOffset, size), size);
}

export function viewInt32(buf: AlignedBuffer8, byteOffset: number, length: number): Int32Array {
  if ((byteOffset & 3) !== 0) throw new RangeError(`Int32Array offset ${byteOffset} is not 4-byte aligned`);
  return new Int32Array(buf.buffer, absolute(buf, byteOffset, length * 4), length);
}

export function viewUint32(buf: AlignedBuffer8, byteOffset: number, length: number): Uint32Array {
  if ((byteOffset & 3) !== 0) throw new RangeError(`Uint32Array offset ${byteOffset} is not 4-byte aligned`);
  return new Uint32Array(buf.buffer, absolute(buf, byteOffset, length * 4), length);
}

export function viewDataView(buf: AlignedBuffer8, byteOffset = 0, byteLength?: number): DataView {
  const size = byteLength ?? buf.byteLength - byteOffset;
  return new DataView(buf.buffer, absolute(buf, byteOffset, size), size);
}

// ---- Magic numbers of "LTRE", stage masks and section numbers ----

/** "LTRE" as a little-endian u32: 0x4552544C */
export const LTRE_MAGIC_U32 = 0x4552544c as const;
// 7: TY_MACHINE kind 4 (externref) and the never-emitted DELAYED ops 1 / 3 / 4 (keyof, mapped, conditional) are retired.
// 8: DECL_CLASS / DECL_IFACE rows carry their type parameters' variance codes (SEC_DECLS captureOffset column, hir/tree/segment.ts declVarianceCodes).
export const LTRE_MAJOR = 8 as const;
export const LTRE_MINOR = 0 as const;
export const LTRE_HDR_FLAG_HAS_MACROS = 1 as const;

/** Stage masks: STAGE_TIR is what the checker and t2-macro write, STAGE_HIR what t6-closures leaves */
/** TK_NEW with a resolved Worker module edge in argument zero. */
export const FLAG_WORKER_ENTRY = 32 as const;
export const STAGE_TIR = 1 as const;
export const STAGE_HIR = 2 as const;

export const SEC_STRINGS = 1 as const;
export const SEC_IMPORTS = 2 as const;
export const SEC_EXPORTS = 3 as const;
export const SEC_DECLS = 4 as const;
export const SEC_TYPES = 5 as const;
export const SEC_BINDS = 6 as const;
export const SEC_NODES = 7 as const;
export const SEC_EXTRA = 8 as const;
export const SEC_POS = 9 as const;
export const SEC_ORIGIN = 10 as const;
export const SEC_LINE_STARTS = 11 as const;
/** 12 was the source map of a removed pass; numbers are not reused. */
export const SEC_EXPANSIONS = 13 as const;
/** Parameters of function declarations (HIR): [off_0..off_declCount] (declCount + 1 offsets into the bindings), then the bindings */
export const SEC_PARAMS = 14 as const;
/**
 * Structured entries of macros (ctx.emitCollection): [namespaceStr, keyStr, payloadStr] triples in the order they were emitted;
 * written only when there are any. Cached with the L2 segment; the program collects them in module initialization order, and the first
 * entry of a namespace and key wins.
 */
export const SEC_COLLECTIONS = 15 as const;
export const SEC_NATIVE = 16 as const;



export function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortUniqueModuleKeys(keys: Iterable<ModuleKey>, excludeSelf?: ModuleKey): ModuleKey[] {
  const set = new Set<ModuleKey>();
  for (const k of keys) {
    if (k !== excludeSelf && k.length > 0) set.add(k);
  }
  return Array.from(set).sort(compareLex);
}

/** One self-delimiting component of a canonical key. */
export const keyPart = (text: string): string => `${text.length}:${text}`;

/** Ordered runtime shape identity, independent of module-local string numbers. */
export const shapeKey = (names: readonly string[]): string => `shape:${names.map(keyPart).join("")}`;
