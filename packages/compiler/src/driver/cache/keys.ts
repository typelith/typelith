// Cache version components shared by all eight buckets. The hashes of the compiler's sources and tools are the version: a tag in a
// key only names what is hashed. Only what those hashes do not cover has a number (store.ts LAYOUT and FORMAT, `intl:v1`).
import { Sha256 } from "../../hir/shared/hash.ts";
import type { Sha256Hex } from "../../hir/ids.ts";

/** Source / tool fingerprints computed by the host (Node host: packages/host-node/src/cache-inputs.mjs). */
export interface CacheInputs {
  /** Front end source: content hash of the compiler/src/fe and compiler/src/hir trees (they import only each other; a unit test checks this). */
  readonly feSource: string;
  /** L5/L6 version: source hash of the compiler from HIR to LLVM and of the LLVM seam. */
  readonly llvmSource: string;
  /** What checks the types and writes TIR: the sha256 of the native lith, or a name of the checker in the compiler itself. Their answers are never exchanged: the text behind a declHash differs. */
  readonly checker: string;
  /** sha256 of the libLLVM shared library file. */
  readonly libllvm: string;
  /** Content hash of the std/lib declarations and packages/tsconfig. */
  readonly stdLibDts: string;
  /** Fingerprint of the caller's session options (tsconfig compiler options, stdClosure, platformConsts etc.): equal fingerprints must mean equal options. */
  readonly options: string;
}

export interface CacheVersions {
  readonly tir: Sha256Hex;
  readonly hir: Sha256Hex;
  readonly obj: Sha256Hex;
  /** For error messages: the composition of each version item (printed on a VERIFY mismatch). */
  readonly describe: string;
}

/** Feeds length-prefixed UTF-8 strings into SHA-256 in order (Sha256.updateFramedUtf8, as the keys in fe/plan.ts do, so string boundaries are unambiguous). */
export function hashParts(tag: string, parts: readonly string[]): Sha256Hex {
  const sha = new Sha256().updateFramedUtf8(tag).updateU32LE(parts.length >>> 0);
  for (const p of parts) sha.updateFramedUtf8(p);
  return sha.digestHex();
}

export function cacheVersions(i: CacheInputs, inspect = false): CacheVersions {
  return {
    tir: hashParts("lith:tier0:tir-version", [i.checker, i.feSource, i.stdLibDts]),
    hir: hashParts("lith:tier0:hir-version", [i.feSource, i.options, ...(inspect ? ["inspect"] : [])]),
    obj: hashParts("lith:tier0:obj-version", [i.libllvm, i.llvmSource, ...(inspect ? ["inspect"] : [])]),
    describe: `checker=${i.checker.slice(0, 16)} fe=${i.feSource.slice(0, 16)} std=${i.stdLibDts.slice(0, 16)} options=${i.options.slice(0, 16)} libllvm=${i.libllvm.slice(0, 16)} llvmSource=${i.llvmSource.slice(0, 16)}`,
  };
}

export interface ObjKeyInput {
  readonly objVersion: Sha256Hex;
  readonly triple: string;
  readonly cpu: string;
  readonly features: string;
  /** Optimization pipeline string (`default<O1>`) and TargetMachine codegen level. */
  readonly pipeline: string;
  readonly codegenLevel: number;
  /** WTF-8 bytes of the .ll text (the caller encodes once and shares them for writing, parsing and hashing; hir/wire/wtf8.ts). */
  readonly llBytes: Uint8Array;
  /** Hash of the liblith.a `available_externally` fast-path bitcode linked into the unit; "none" when no bitcode is linked. */
  readonly fastpath: string;
}

/** `obj/`: H(LLVM_VERSION, TargetSpec[triple, cpu, features, optLevel], llContentHash, inlinedLiblithFastpathHash). */
export function objKey(i: ObjKeyInput): { readonly key: Sha256Hex; readonly llHash: Sha256Hex } {
  const llHash = new Sha256().updateBytes(i.llBytes).digestHex();
  const key = hashParts("obj", [i.objVersion, i.triple, i.cpu, i.features, i.pipeline, String(i.codegenLevel), llHash, i.fastpath]);
  return { key, llHash };
}
