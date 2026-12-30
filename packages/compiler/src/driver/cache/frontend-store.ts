// L1 `tir/` and L2 `hir/`: tier0 implementation of the front end cache seam FrontendCacheStore (fe/host.ts). The front end computes the keys (fe/plan.ts).
// The driver passes their version items through session options (checkerVersion = versions.tir, compilerHirVersion = versions.hir; see keys.ts).
//
// Entry encoding (this module is the only codec for both entry kinds):
//   u32 string count, then per string u32 byte length + UTF-8; u32 segment byte length + "LTRE" segment bytes
//   TIR: strings = [declHash, …externalDeps]; HIR: strings = [macroDeps count, …macroDeps, warning count, …warnings, std dependency count, …(module, declHash), …(macroInput path, content hash)]
// The segment is aligned relative to the LT0B file header, so a disk hit refers to the shared file view directly.
//
// VERIFY: getTir / getHir always report a miss, the front end recomputes and calls put, and put compares with the cached bytes (Tier0Store.check).

import type { AlignedBuffer8, DefKey, Sha256Hex, ModuleKey } from "../../hir/ids.ts";
import { compareLex, allocAligned8, alignUp8, ensureAligned8, viewUint8 } from "../../hir/ids.ts";
import { decodeTreeSeg } from "../../hir/wire/wire.ts";
import { decodeWtf8, encodeWtf8 } from "../../hir/wire/wtf8.ts";
import type { FrontendDiag, FrontendCacheStore, HirSegmentEntry, HirCacheEntry, TirCacheEntry } from "../../fe/host.ts";
import type { MacroInput } from "../../fe/macro-input.ts";
import type { FrontendSessionOptions } from "../../fe/session-types.ts";
import { macroOptionsJson } from "../workers/macro-worker-program.ts";
import { hashParts, type CacheVersions } from "./keys.ts";
import { MAX_RECORD_FIELDS, recordCursor, recordRows } from "./record-reader.ts";
import { HEADER, type Tier, type Tier0Store } from "./store.ts";

/**
 * Session options that do not affect the output or are already in the key (check switches, buffer kind). withTier0Versions fills the version items.
 * macroImplHash / macroRegistry / macroDecorators / macroImportTriggers / macroOptions /
 * nativeReachability must be folded explicitly into sessionOptionsFingerprint.
 */
const NEUTRAL_OPTIONS = new Set([
  "verifyFull",
  "verifyIncremental",
  "sharedBuffers",
  "checkerVersion",
  "compilerHirVersion",
  "onPhase",
  "deferCacheWrites",
  // What it chooses reaches the keys round by round: decorators in the TIR key, the implementation hash in the HIR key
  "macroSource",
]);

/** WeakMap registering deterministic fingerprints for `nativeReachability(fns)` callbacks (Lith-subset safe). */
const NATIVE_REACHABILITY_FINGERPRINTS = new WeakMap<object, string>();

export function tagNativeReachability<T extends NonNullable<FrontendSessionOptions["nativeReachability"]>>(fn: T, fingerprint: string): T {
  NATIVE_REACHABILITY_FINGERPRINTS.set(fn, fingerprint);
  return fn;
}

/**
 * Fingerprint of the session options (part of CacheInputs.options): stdClosure, maxMacroDepth, macroImplHash, macroRegistry,
 * fingerprinted nativeReachability, packageOptions and the caller's project description (`project`: tsconfig compiler options etc.).
 * Any unknown option, or a function option without a fingerprint (platformConsts, t4Helpers, t5Options, assembleOptions etc.), throws,
 * so nothing can bypass the cache fingerprint.
 */
export function sessionOptionsFingerprint(opts: FrontendSessionOptions, project: string): string {
  const parts: string[] = [project];
  for (const [k, v] of Object.entries(opts).sort((a, b) => compareLex(a[0], b[0]))) {
    if (v === undefined || NEUTRAL_OPTIONS.has(k)) continue;
    if (k === "stdClosure" || k === "maxMacroDepth" || k === "macroImplHash") {
      parts.push(`${k}=${String(v)}`);
    } else if (k === "macroRegistry") {
      const reg = opts.macroRegistry!;
      parts.push(hashParts("macroRegistry", [...reg].sort()));
    } else if (k === "macroDecorators") {
      const decs = opts.macroDecorators!;
      parts.push(hashParts("macroDecorators", [...decs].sort()));
    } else if (k === "macroImportTriggers") {
      const triggers = opts.macroImportTriggers!;
      parts.push(hashParts("macroImportTriggers", [...triggers].sort()));
    } else if (k === "macroOptions") {
      if (typeof v === "function") {
        throw new Error("tier0: a function-valued macroOptions has no content fingerprint and cannot be used with the persistent cache");
      }
      parts.push(hashParts("macroOptions", [macroOptionsJson(v)]));
    } else if (k === "nativeReachability") {
      const fp = typeof v === "function" ? NATIVE_REACHABILITY_FINGERPRINTS.get(v) : undefined;
      if (fp === undefined || fp.length === 0) {
        throw new Error("tier0: nativeReachability has no content fingerprint and cannot be used with the persistent cache");
      }
      parts.push(`nativeReachability=${fp}`);
    } else if (k === "packageOptions") {
      parts.push(hashParts("packageOptions", [opts.packageOptions!.llvmRoot === undefined ? "no-jit" : "jit"]));
    } else {
      throw new Error(`tier0: session option ${k} is not part of the cache key fingerprint (driver/cache/frontend-store.ts sessionOptionsFingerprint), so this session cannot use the persistent cache`);
    }
  }
  return hashParts("lith:tier0:session-options", parts);
}

/** Fills the L1 / L2 version items (keys.ts) into the session options. */
export function withTier0Versions(opts: FrontendSessionOptions, versions: CacheVersions): FrontendSessionOptions {
  return { ...opts, checkerVersion: versions.tir, compilerHirVersion: versions.hir };
}

export function encodeFrontendEntry(strings: readonly string[], seg: AlignedBuffer8): Uint8Array {
  const parts = strings.map((s) => encodeWtf8(s));
  let size = 4 + 4 + seg.byteLength;
  for (const p of parts) size += 4 + p.byteLength;
  size = alignUp8(HEADER + size - seg.byteLength) - HEADER + seg.byteLength;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let at = 0;
  dv.setUint32(at, parts.length, true);
  at += 4;
  for (const p of parts) {
    dv.setUint32(at, p.byteLength, true);
    out.set(p, at + 4);
    at += 4 + p.byteLength;
  }
  dv.setUint32(at, seg.byteLength, true);
  out.set(viewUint8(seg, 0, seg.byteLength), size - seg.byteLength);
  return out;
}

export function decodeFrontendEntry(bytes: Uint8Array): { readonly strings: string[]; readonly seg: AlignedBuffer8 } {
  if (bytes.length < 8) throw new Error("truncated tier0 entry");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const n = dv.getUint32(at, true);
  at += 4;
  if (n > MAX_RECORD_FIELDS || n > (bytes.length - 8) / 4) throw new Error("invalid tier0 field count");
  const strings: string[] = [];
  for (let i = 0; i < n; i++) {
    if (at + 8 > bytes.length) throw new Error("truncated tier0 field");
    const len = dv.getUint32(at, true);
    if (at + 8 + len > bytes.byteLength) throw new Error("truncated tier0 string");
    strings.push(decodeWtf8(bytes, at + 4, at + 4 + len));
    at += 4 + len;
  }
  const segLen = dv.getUint32(at, true);
  at = alignUp8(HEADER + at + 4) - HEADER;
  if (at + segLen !== bytes.byteLength) throw new Error(`tier0 front end entry length mismatch (segment ${segLen} bytes, entry ${bytes.byteLength} bytes)`);
  const seg = ensureAligned8(bytes.subarray(at), true);
  return { strings, seg };
}

/** For error messages: the module key in the segment header (omitted if the segment is corrupt). */
function moduleOf(seg: AlignedBuffer8): string {
  if (seg.byteLength === 0) return "(dependency index)";
  try {
    return decodeTreeSeg(seg).moduleKey;
  } catch {
    return "(undecodable segment)";
  }
}

export class Tier0FrontendCacheStore implements FrontendCacheStore {
  /** `describeVersions`: the composition of the version items (CacheVersions.describe), printed on a VERIFY mismatch. */
  private readonly store: Tier0Store;
  private readonly describeVersions: string;

  constructor(store: Tier0Store, describeVersions: string) {
    this.store = store;
    this.describeVersions = describeVersions;
  }

  /** A decode failure (field parsing included) is always a miss (Tier0Store.getWith) and does not throw. */
  private lookup<T>(tier: Tier, key: Sha256Hex, build: (e: { readonly strings: string[]; readonly seg: AlignedBuffer8 }) => T): T | undefined {
    if (this.store.verify) return undefined;
    return this.store.getWith(tier, key, (bytes) => build(decodeFrontendEntry(bytes)));
  }

  private save(tier: Tier, key: Sha256Hex, strings: readonly string[], seg: AlignedBuffer8, keyFormula: string): void {
    const bytes = encodeFrontendEntry(strings, seg);
    if (this.store.verify) {
      this.store.check(tier, key, bytes, () => `module ${moduleOf(seg)}; key = ${keyFormula}; version terms: ${this.describeVersions}`);
    } else {
      this.store.write(tier, key, bytes);
    }
  }

  getTir(validityKey: Sha256Hex): Promise<TirCacheEntry | undefined> {
    return Promise.resolve(this.lookup("tir", validityKey, (e): TirCacheEntry => {
      if (!e.seg.byteLength) throw new Error("missing TIR segment");
      const declHash = recordCursor(e.strings).digest();
      return { declHash, externalDeps: e.strings.slice(1) as ModuleKey[], ltre: e.seg };
    }));
  }

  putTir(validityKey: Sha256Hex, entry: TirCacheEntry): void {
    this.save("tir", validityKey, [entry.declHash, ...entry.externalDeps], entry.ltre,
      "H(checkerVersion + config, logicalPath, resolutionHash, moduleKey, role, depDeclHashes, sccPartnerSources) (fe/plan.ts computeTirValidityKey)");
  }

  getHir(hirKey: Sha256Hex, base = true): Promise<HirCacheEntry | undefined> {
    if (base) {
      const index = this.lookup("hirDeps", hirKey, e => {
        if (e.seg.byteLength) throw new Error("unexpected dependency index segment");
        const { string, count, finish } = recordCursor(e.strings);
        const discoveredDeps = recordRows(count(1), string) as ModuleKey[];
        const macroDeps = recordRows(count(1), string) as ModuleKey[];
        const macroInputs = recordRows(count(1), string);
        finish();
        return { discoveredDeps, macroDeps, macroInputs };
      });
      if (index !== undefined) return Promise.resolve(index);
    }
    return Promise.resolve(this.lookup("hir", hirKey, (e): HirSegmentEntry => {
      const { string, uint, digest, count, pairCount, finish, invalid } = recordCursor(e.strings);
      if (!e.seg.byteLength) invalid();
      const macroDeps = recordRows(count(1), string) as ModuleKey[];
      const warnings = recordRows<FrontendDiag>(count(7), () => {
        const code = string(), message = string(), file = string(), utf8Pos = uint(), utf8End = uint();
        const line = uint(), col = uint();
        if (utf8End < utf8Pos || !line || !col) invalid();
        return { code, message, file, utf8Pos, utf8End, line, col, severity: "warning" };
      });
      const stdDeps = recordRows<[ModuleKey, Sha256Hex]>(count(2), () => [string() as ModuleKey, digest()]);
      const libAliases = recordRows<[DefKey, DefKey]>(count(2), () => [string() as DefKey, string() as DefKey]);
      const workerEntries = recordRows<[ModuleKey, number]>(count(2), () => [string() as ModuleKey, uint()]);
      const macroInputs = recordRows<MacroInput>(pairCount(), () => ({ path: string(), hash: digest(true) }));
      finish();
      return { macroDeps, warnings, stdDeps, libAliases, workerEntries, macroInputs, ltre: e.seg };
    }));
  }

  putHir(hirKey: Sha256Hex, entry: HirCacheEntry): void {
    if ("discoveredDeps" in entry) {
      const { discoveredDeps, macroDeps, macroInputs } = entry;
      const strings = [String(discoveredDeps.length), ...discoveredDeps, String(macroDeps.length), ...macroDeps, String(macroInputs.length), ...macroInputs];
      // What a macro reads next may depend on what it read first, so an index that names files is not a function of its key.
      if (this.store.verify && macroInputs.length > 0) this.store.write("hirDeps", hirKey, encodeFrontendEntry(strings, allocAligned8(0)));
      else this.save("hirDeps", hirKey, strings, allocAligned8(0), "HIR base key → discovered module keys and macro input paths");
      return;
    }
    const strings = [String(entry.macroDeps.length), ...entry.macroDeps, String(entry.warnings.length)];
    for (const w of entry.warnings) strings.push(w.code, w.message, w.file, String(w.utf8Pos), String(w.utf8End), String(w.line), String(w.col));
    strings.push(String(entry.stdDeps.length));
    for (const [mod, hash] of entry.stdDeps) strings.push(mod, hash);
    strings.push(String(entry.libAliases.length));
    for (const [lib, impl] of entry.libAliases) strings.push(lib, impl);
    strings.push(String(entry.workerEntries.length));
    for (const [mod, id] of entry.workerEntries) strings.push(mod, String(id));
    for (const input of entry.macroInputs) strings.push(input.path, input.hash);
    this.save("hir", hirKey, strings, entry.ltre,
      "H(compilerHirVersion, tirContentHash, hirEnvironmentHash(macroImplHash, std bindings, platformConsts, ambient declarations), (externalDeps ∪ SCC partners ∪ macroDeps ∪ stdDeps) declHashes ∪ macroDeps the module evaluates ∪ macroInputs content hashes) (fe/plan.ts computeHirCacheKey); entry carries its envelope (stdDeps, libAliases, workerEntries), validated on lookup");
  }
}
