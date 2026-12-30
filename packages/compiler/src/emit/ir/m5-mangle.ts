// Deterministic symbol mangling of @typelith/compiler/emit. All symbols are decided only by DefKey / ModuleKey / selector strings,
// independent of compile order and worker count. Field names and selectors may contain any character and are digests in symbols: what follows `@` is a symbol version when linking a shared library.

import { shapeKey } from "../../hir/ids.ts";
import { CheckedNameHashes } from "../../hir/shared/hash.ts";
import { encodeWtf8 } from "../../hir/wire/wtf8.ts";

/**
 * The 16 hex digits in symbol names are the CanonHash64 of a key (DefKey, selector, property name, module key, ...). Two keys with one digest would make two symbols
 * collide at link time (weak_odr adapter stubs would merge silently), so every mint is checked against this table and a collision is an ICE. The table is per emitting process: the symbols each program root unit
 * and module unit references (callees, class method stubs, dispatch tables) are checked in the process that mints them.
 */
const SYMBOL_HASHES = new CheckedNameHashes("symbol name");
const HASH16_CACHE = new Map<string, string>(); // detour-ok: memoize verified key -> 16-hex digest after CheckedNameHashes collision check
const HEX_ESCAPE: readonly string[] = Array.from(
  { length: 256 },
  (_, b) => `\\${b.toString(16).padStart(2, "0").toUpperCase()}`,
);

export function hash16(str: string): string {
  let hit = HASH16_CACHE.get(str);
  if (hit === undefined) {
    hit = SYMBOL_HASHES.hash(str);
    HASH16_CACHE.set(str, hit);
  }
  return hit;
}

/**
 * A quoted string in LLVM IR text (`source_filename`, quoted global names, ...): WTF-8 bytes (hir/wire/wtf8.ts; a well-formed string is its UTF-8), printable ASCII as is, `"`, backslash, control characters and
 * non-ASCII bytes as `\XX` (the only escape the LLVM assembler accepts; not the JSON `\uXXXX`).
 */
export function llStr(str: string): string {
  let firstEsc = -1;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (ch > 0x7f) return llStrWtf8(str);
    if (firstEsc < 0 && (ch < 0x20 || ch === 0x7f || ch === 0x22 || ch === 0x5c)) firstEsc = i;
  }
  if (firstEsc < 0) return `"${str}"`;
  let out = str.slice(0, firstEsc);
  for (let i = firstEsc; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (ch >= 0x20 && ch < 0x7f && ch !== 0x22 && ch !== 0x5c) out += str[i];
    else out += HEX_ESCAPE[ch]!;
  }
  return `"${out}"`;
}

function llStrWtf8(str: string): string {
  return llQuotedBytes(encodeWtf8(str));
}

function llQuotedBytes(bytes: Uint8Array): string {
  let out = "";
  for (const ch of bytes) {
    if (ch >= 0x20 && ch < 0x7f && ch !== 0x22 && ch !== 0x5c) out += String.fromCharCode(ch);
    else out += HEX_ESCAPE[ch]!;
  }
  return `"${out}"`;
}

/** An LLVM `c"…"` byte string constant (shares the byte hex escape table with `llStr`). */
export function llBytes(bytes: Uint8Array): string {
  return `c${llQuotedBytes(bytes)}`;
}

/** An LLVM global name (quoted and escaped). */
export function llGlobal(name: string): string {
  return `@${llStr(name)}`;
}

export const sym = {
  fn: (defKey: string): string => `lithfn_${hash16(defKey)}`,
  members: (defKey: string): string => `lith_members.${hash16(defKey)}`,
  fslot: (defKey: string): string => `lith_fslot.${hash16(defKey)}`,
  fnImpl: (defKey: string, epoch: number): string => `lithfn_${hash16(defKey)}$v${epoch}`,
  /** Named by the DefKey of the method / accessor implementation: a non-overridden inherited method shares the parent's. */
  mthunk: (implDef: string): string => `lith_mthunk.${hash16(implDef)}`,
  /** Dispatch table: the `spread` one takes argc arguments and spreads the last (SEND_SPREAD). */
  dispatch: (selector: string, argc: number, spread = false): string => `lith_ds.${hash16(selector)}.${argc}${spread ? ".spread" : ""}`,
  noCtorThunk: (key: string): string => `lith_hot_noctor.${hash16(key)}`,
  allocation: (defKey: string): string => `lith_hot_alloc.${hash16(defKey)}`,
  tyid: (defKey: string): string => `lith_tyid.${hash16(defKey)}`,
  /** The reflect trampoline of a `@reflect` method (MethodInfo.invoke, m5-reflect.ts). */
  reflectTrampoline: (defKey: string): string => `lith_rtramp.${hash16(defKey)}`,
  /** By-name read / write `@reflect` trampolines (forwarding to the property tables `prop`, m5-reflect.ts). */
  reflectProp: (kind: string, name: string): string => `lith_rprop${kind}.${hash16(name)}`,
  pre: (defKey: string): string => `lith_pre.${hash16(defKey)}`,
  preEnd: (defKey: string): string => `lith_pre_end.${hash16(defKey)}`,
  slot: (classDef: string, field: string, generation = ""): string => `lith_slot.${hash16(classDef)}${generation}.${hash16(field)}`,
  goff: (defKey: string): string => `lith_goff.${hash16(defKey)}`,
  goffTdz: (defKey: string): string => `lith_goff_tdz.${hash16(defKey)}`,
  cthunk: (defKey: string, repKey: string): string => `lith_cthunk.${hash16(defKey)}.${repKey}`,
  sclo: (defKey: string): string => `lith_sclo.${hash16(defKey)}`,
  /** Type number symbol of a shape (key `shape:` + the length-prefixed property names `<len>:<name>`, so separators in names cannot collide; never collides with a DefKey). */
  shapeKey,
  /** The key of a class value (the static closure of `typeof C`; never collides with DefKeys or shape keys). */
  ctorKey: (classDef: string): string => `ctor:${classDef}`,
  stdMethodKey: (def: string): string => `stdmethod:${def}`,
  prop: (kind: string, name: string): string => `lith_p${kind}.${hash16(name)}`,
  moduleUnit: (moduleKey: string): string => `mod_${hash16(moduleKey)}`,
};

/** Fixed symbols of the program root and the support unit. */
export const TYPE_INFOS = "lith_type_infos";
export const TYPE_COUNT = "lith_type_count";
export const CG_TO_STRING = "lith_cg_to_string";
export const CG_TO_NUMBER = "lith_cg_to_number";
export const CG_ARRAY_GET = "lith_cg_array_get";
export const CG_TYPE_ERROR = "lith_cg_type_error";
export const CG_STATUS_ERROR = "lith_cg_status_error";
/** `arr.setLen` failed: a TypeError for a frozen array, otherwise a RangeError (m5-support.ts). */
export const CG_ARRAY_LENGTH_ERROR = "lith_cg_array_length_error";
/** Sets a TypeError / ReferenceError / RangeError: defined by the program root, which calls the std language item to build a std Error object (m5-program-units.ts). */
export const CG_RAISE = "lith_cg_raise";
/** Stack exhausted: a runtime trap (`lith: trap: call stack exhausted`, exit code 2), does not return. */
export const CG_STACK_EXHAUSTED = "lith_cg_stack_exhausted";
export const CG_TYPEOF = "lith_cg_typeof";
export const CG_INSTANCEOF = "lith_cg_instanceof";
/** Hot programs: nonzero once a patch changed the layout of any class (see fieldGuard). */
export const HOT_RELAID = "lith_hot_relaid";
export const CG_CALL = "lith_cg_call";
export const CG_ARRAY_SET = "lith_cg_array_set";
export const CG_ARRAY_PUSH = "lith_cg_array_push";
export const CG_CHAR_CODE_AT = "lith_cg_char_code_at";
/** The string hash from the code units, for a header whose hash is still 0 (`string.hash`, m5-registry.ts). */
export const CG_STRING_HASH = "lith_cg_string_hash";
/** Support functions of registry primitives (m5-support.ts): arr.alloc / allocRep / allocLike (number storage is zeroed) and arr.fill. */
export const CG_ARRAY_ALLOC = "lith_cg_array_alloc";
export const CG_ARRAY_FILL = "lith_cg_array_fill";
/** Unaligned accesses of shared memory, byte by byte (m5-registry.ts sharedWide). */
export const CG_SHARED_LOAD = "lith_cg_shared_load";
export const CG_SHARED_STORE = "lith_cg_shared_store";
/** `x instanceof k` (k a runtime class value): the program root takes the class preorder interval by the type number of k (m5-tables.ts). */
export const INSTANCEOF_VALUE_FN = "lith_instanceof_value";

/** All references in a patch (including the thunk body and the closure descriptor)
 * resolve through the same immutable generation selection. */
export function patchSymbols(generations: ReadonlyMap<string, number>): typeof sym {
  const suffix = (def: string): string => {
    const generation = generations.get(def);
    return generation === undefined ? "" : `$g${generation}`;
  };
  return {
    ...sym,
    fn: d => sym.fn(d) + suffix(d),
    fnImpl: (d, epoch) => sym.fnImpl(d, epoch) + suffix(d),
    fslot: d => sym.fslot(d) + suffix(d),
    cthunk: (d, rep) => sym.cthunk(d, rep) + suffix(d),
    mthunk: d => sym.mthunk(d) + suffix(d),
    tyid: d => sym.tyid(d) + suffix(d),
    members: d => sym.members(d) + suffix(d),
    slot: (d, name) => sym.slot(d, name, suffix(d)),
    sclo: d => sym.sclo(d) + suffix(d),
  };
}
