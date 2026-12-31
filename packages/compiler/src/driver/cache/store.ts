export interface CacheDelta {
  readonly stats: Readonly<Record<Tier, TierStats>>;
  readonly mismatches: readonly string[];
  readonly writeError: string | undefined;
}

// LT0B: immutable checked entries. Only promotion and writes touch metadata.
import { crc32 } from "#compress";
import type { Sha256Hex } from "../../hir/ids.ts";
import type { DriverHost } from "../host.ts";
import { verifies } from "../environment.ts";

export const TIERS = ["tir", "hir", "hirDeps", "emit", "obj", "macro", "intl", "cmd", "bitcode"] as const;
export type Tier = typeof TIERS[number];
export const TIER_NAMES: Readonly<Record<Tier, string>> = { tir: "tir", hir: "hir", hirDeps: "hirDeps", emit: "emit", obj: "obj", macro: "macro", intl: "intl", cmd: "cmd", bitcode: "bitcode" };

const LAYOUT = "v3";
const MAGIC = 0x4230544c; // "LT0B" little-endian
const FORMAT = 3;
/** Magic, format, payload length, checksum. */
export const HEADER = 16;

/** Payload checksum: CRC-32, by the host's native code, since every entry that is read goes through it. It only catches a bad disk or a truncated
 * file whose length still matches. It is not a cryptographic hash (the key is a content hash). */
export function payloadChecksum(p: Uint8Array): number {
  return crc32(p);
}

export interface TierStats {
  hits: number;
  misses: number;
  writes: number;
  /** Number of recompute-and-compare checks under VERIFY (including first writes of absent entries). */
  verified: number;
  bytesRead: number;
  bytesWritten: number;
}

export class CacheVerifyError extends Error {
  readonly tier: Tier;
  readonly key: Sha256Hex;
  constructor(tier: Tier, key: Sha256Hex, detail: string) {
    super(`tier0 VERIFY mismatch in ${TIER_NAMES[tier]} (key ${key}): ${detail}`);
    this.name = "CacheVerifyError";
    this.tier = tier;
    this.key = key;
  }
}

type CacheFsMember = "readFileIfExists" | "writeFileAtomic" | "mkdirp" | "join" | "cacheFs" | "toolchainCache";
export type CacheFs = Pick<DriverHost, CacheFsMember>;

export function firstDifference(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

/** The hosts (one per process, by the object their copies share) that were told the cache cannot be written. */
const TOLD = new WeakSet<object>();

export class Tier0Store {
  readonly stats: Record<Tier, TierStats> = zeroStats();
  /** Mismatches found by VERIFY. Recorded before CacheVerifyError is thrown, so a caller that swallows the error can still report failure. */
  readonly mismatches: string[] = [];
  /** The first failed write of a store that has no `warn` (a pool worker's): it travels in the delta to the store that has one. */
  private writeError: string | undefined;

  snapshot(): () => CacheDelta {
    const before = zeroStats(), start = this.mismatches.length;
    addStats(before, this.stats);
    return () => {
      const stats = zeroStats();
      addStats(stats, this.stats);
      addStats(stats, before, -1);
      return { stats, mismatches: this.mismatches.slice(start), writeError: this.writeError };
    };
  }

  merge(delta: CacheDelta | undefined): void {
    if (!delta) return;
    addStats(this.stats, delta.stats);
    for (const mismatch of delta.mismatches) this.mismatches.push(mismatch);
    if (delta.writeError !== undefined) this.writeFailed(delta.writeError);
  }
  private readonly quota: number;
  readonly root: string;
  /** Where entries are looked for, in this order: the two generations of this cache, and what came with the toolchain, which is only read. */
  readonly places: readonly string[];

  private readonly fs: CacheFs;
  readonly verify: boolean;
  private readonly warn: ((text: string) => void) | undefined;

  /** `cacheDir` is the cache root (LITH_CACHE_DIR); this store owns lith-tier0/ under it. */
  constructor(fs: CacheFs, cacheDir: string, verify: boolean, maxGB = 8, warn?: (text: string) => void) {
    this.warn = warn;
    this.quota = (Number.isFinite(maxGB) && maxGB > 0 ? maxGB : 8) * 1024 ** 3;
    this.fs = fs;
    this.verify = verify;
    this.root = fs.join(cacheDir, "lith-tier0", LAYOUT);
    const shipped = fs.toolchainCache;
    this.places = [fs.join(this.root, "cur"), fs.join(this.root, "old"), ...shipped === undefined ? [] : [fs.join(shipped, "lith-tier0", LAYOUT, "cur")]];
  }

  private pathOf(tier: Tier, key: Sha256Hex, place = this.places[0]!): { dir: string; file: string } {
    const dir = this.fs.join(place, tier, key.slice(0, 2));
    return { dir, file: this.fs.join(dir, key) };
  }

  read(tier: Tier, key: Sha256Hex): Uint8Array | undefined {
    const cur = this.pathOf(tier, key);
    const hit = this.checked(tier, cur.file);
    if (hit !== undefined) return hit ?? undefined;
    const old = this.pathOf(tier, key, this.places[1]);
    const payload = this.checked(tier, old.file) ?? undefined;
    if (payload === undefined) return this.shipped(tier, key);
    else {
      try {
        this.fs.mkdirp(cur.dir);
        this.fs.cacheFs.link(old.file, cur.file);
        // the generation that holds it now is that much fuller; the next write retires it, not this read
        this.account(HEADER + payload.byteLength, false);
      } catch { /* another writer, rollover or cross-device link */ }
    }
    return payload;
  }

  private shipped(tier: Tier, key: Sha256Hex): Uint8Array | undefined {
    const place = this.places[2];
    return place === undefined ? undefined : this.checked(tier, this.pathOf(tier, key, place).file) ?? undefined;
  }

  /** A corrupt current entry must be replaced even if an older copy exists. */
  private checked(tier: Tier, file: string): Uint8Array | null | undefined {
    const raw = this.fs.readFileIfExists(file, tier === "tir" || tier === "hir");
    if (raw === undefined) return undefined;
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.byteLength < HEADER || dv.getUint32(0, true) !== MAGIC || dv.getUint32(4, true) !== FORMAT || dv.getUint32(8, true) !== raw.byteLength - HEADER) {
      return null;
    }
    const payload = raw.subarray(HEADER);
    if (dv.getUint32(12, true) !== payloadChecksum(payload)) return null;
    this.stats[tier].bytesRead += raw.byteLength;
    return payload;
  }

  write(tier: Tier, key: Sha256Hex, payload: Uint8Array): void {
    const { dir, file } = this.pathOf(tier, key);
    const out = new Uint8Array(HEADER + payload.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, MAGIC, true);
    dv.setUint32(4, FORMAT, true);
    dv.setUint32(8, payload.byteLength, true);
    dv.setUint32(12, payloadChecksum(payload), true);
    out.set(payload, HEADER);
    for (let attempt = 0; ; attempt++) {
      try {
        this.fs.mkdirp(dir);
        // Not flushed to the disk: `checked` takes what a power loss leaves for a miss
        this.fs.writeFileAtomic(file, out, false);
        break;
      } catch (error) {
        if (attempt < 2) continue; // cur may have rotated under the writer
        if (this.verify) throw error;
        this.writeFailed(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    this.account(out.length);
    this.stats[tier].writes++;
    this.stats[tier].bytesWritten += out.byteLength;
  }

  /** Count bytes added to `cur` (an entry, or a file kept beside the entries) and retire it past the quota. */
  account(bytes: number, retire = true): void {
    const ops = this.fs.cacheFs;
    if (ops === undefined) return;
    const cur = this.fs.join(this.root, "cur");
    try {
      // O_APPEND gives two shared counters without read-modify-write races.
      // Split bytes into KiB and remainder. Both counters rotate with cur.
      const blocks = ops.appendSize(this.fs.join(cur, ".blocks"), bytes >>> 10);
      const tail = ops.appendSize(this.fs.join(cur, ".tail"), bytes & 1023);
      if (retire && blocks * 1024 + tail > this.quota) this.rotate();
    } catch { /* eviction races do not invalidate the build */ }
  }

  /** The cache only saves time: a full disk or a read-only root costs the entry, not the build. Said once per process. */
  private writeFailed(message: string): void {
    if (this.warn === undefined) {
      this.writeError ??= message;
    } else if (!TOLD.has(this.fs.cacheFs)) {
      TOLD.add(this.fs.cacheFs);
      this.warn(`lith: warning: cannot write the compile cache in ${this.root}, so this build is not cached: ${message}\n`);
    }
  }

  /**
   * Retire a full `cur`. The rename that takes it away has one winner per generation, and only what was taken is measured: a
   * writer that lost the race holds the winner's new generation, which is not full and goes back.
   */
  private rotate(): void {
    const ops = this.fs.cacheFs;
    const cur = this.fs.join(this.root, "cur");
    const old = this.fs.join(this.root, "old");
    const taken = ops.temp(old);
    ops.rename(cur, taken);
    const size = ops.appendSize(this.fs.join(taken, ".blocks"), 0) * 1024 + ops.appendSize(this.fs.join(taken, ".tail"), 0);
    const full = size > this.quota;
    const trash = ops.temp(old);
    try {
      if (full) try { ops.rename(old, trash); } catch { /* no previous generation */ }
      ops.rename(taken, full ? old : cur);
    } catch {
      ops.remove(taken); // another writer already made a new cur, or retired its own generation
    }
    this.fs.mkdirp(cur);
    if (!full) return;
    ops.remove(trash);
    // The removal runs behind the build: a process killed during it leaves its trash here for a later rotation.
    for (const { name, changed } of ops.list(this.root)) { // detour-ok: names of temporary files, no symbol names
      if (name.includes(".tmp-") && Date.now() - changed > 86_400_000) ops.remove(this.fs.join(this.root, name));
    }
  }

  /** Lookup: counts a hit or a miss. Under VERIFY the caller must not use it to skip the computation (use through / check). */
  get(tier: Tier, key: Sha256Hex): Uint8Array | undefined {
    const v = this.read(tier, key);
    if (v === undefined) this.stats[tier].misses++;
    else this.stats[tier].hits++;
    return v;
  }

  /** Hit-only lookup: counts a hit; a miss counts nothing (the caller then recomputes through `through`, which counts the miss; used to probe L6 before dispatch). */
  peek(tier: Tier, key: Sha256Hex): Uint8Array | undefined {
    const v = this.read(tier, key);
    if (v !== undefined) this.stats[tier].hits++;
    return v;
  }

  /**
   * Lookup and decode: a payload that passes header and checksum but cannot be decoded (format drift, or a writer that failed outside the checksum) is also a miss and never throws.
   * `decode` also throws for an entry that was made of other files: that of the toolchain under the same key is tried then.
   * The bad entry is not deleted: the following `write` replaces it atomically.
   */
  getWith<T>(tier: Tier, key: Sha256Hex, decode: (payload: Uint8Array) => T): T | undefined {
    const found = this.read(tier, key);
    for (const payload of found === undefined ? [] : [() => found, () => this.shipped(tier, key)]) {
      const bytes = payload();
      if (bytes !== undefined) try {
        const value = decode(bytes);
        this.stats[tier].hits++;
        return value;
      } catch { /* undecodable entry: fall through to a miss */ }
    }
    this.stats[tier].misses++;
    return undefined;
  }

  /**
   * VERIFY comparison: an existing entry must equal the bytes just computed (else CacheVerifyError; `describe` gives the key composition); an absent entry is written.
   * Counts a hit or miss ("would it have hit") and verified.
   * For entries that record their own inputs, pass `current`: a stale (or undecodable) entry is replaced without comparison.
   */
  check(tier: Tier, key: Sha256Hex, payload: Uint8Array, describe: () => string, current?: (cached: Uint8Array) => boolean): void {
    const cached = this.read(tier, key);
    this.stats[tier].verified++;
    if (cached === undefined || current?.(cached) === false) {
      this.stats[tier].misses++;
      this.write(tier, key, payload);
      return;
    }
    this.stats[tier].hits++;
    const at = firstDifference(cached, payload);
    if (at >= 0) {
      const err = new CacheVerifyError(tier, key, `${describe()}; cached ${cached.byteLength} bytes, recomputed ${payload.byteLength} bytes, first difference at byte ${at}`);
      this.mismatches.push(err.message);
      throw err;
    }
  }

  /** Get or compute: a hit returns directly; a miss computes and writes. Under VERIFY it always computes and compares with the cache. */
  through(tier: Tier, key: Sha256Hex, describe: () => string, compute: () => Uint8Array): Uint8Array {
    if (this.verify) {
      const fresh = compute();
      this.check(tier, key, fresh, describe);
      return fresh;
    }
    const hit = this.get(tier, key);
    if (hit !== undefined) return hit;
    const fresh = compute();
    this.write(tier, key, fresh);
    return fresh;
  }
}

function emptyStats(): TierStats {
  return { hits: 0, misses: 0, writes: 0, verified: 0, bytesRead: 0, bytesWritten: 0 };
}

/** Adds the statistics of one run to a total (corpus-run sums its worker processes). */
export function addStats(into: Record<Tier, TierStats>, from: Readonly<Record<Tier, Readonly<TierStats>>>, sign = 1): void {
  for (const t of TIERS) {
    const a = into[t];
    const b = from[t];
    a.hits += sign * b.hits;
    a.misses += sign * b.misses;
    a.writes += sign * b.writes;
    a.verified += sign * b.verified;
    a.bytesRead += sign * b.bytesRead;
    a.bytesWritten += sign * b.bytesWritten;
  }
}

/**
 * The cache root, if what lith keeps in it can be trusted. Programs that are linked and run come out of lith-tier0, so this
 * one check of the directory that lith makes covers all of them; the root is the user's and is not changed. Who can write the
 * root can still swap lith-tier0 in the middle of a build: their own one is refused at the next open. Undefined: build
 * without a cache. Windows has no owner or mode to ask: the directory's ACL decides there.
 */
export function usableCacheDir(host: Pick<DriverHost, "platform" | "mkdirp" | "keepPrivate" | "join" | "exists" | "cacheFs">, dir: string, warn: (text: string) => void): string | undefined {
  if (host.platform === "win32") return dir;
  const held = host.join(dir, "lith-tier0");
  try {
    host.mkdirp(dir);
    host.mkdirp(held, 0o700);
  } catch {
    if (!host.exists(held)) return dir; // nothing there to read, and the store reports what it cannot write
  }
  const aside = host.cacheFs.temp(held);
  let access: ReturnType<DriverHost["keepPrivate"]>;
  try {
    access = host.keepPrivate(held, aside);
  } catch {
    // another process set it aside at this moment: look once more at what is there now
    try {
      host.mkdirp(held, 0o700);
      access = host.keepPrivate(held, aside);
    } catch { access = "refused"; }
  }
  if (access === "refused") {
    warn(`lith: ${held} belongs to another user or cannot be closed to others: building without the cache\n`);
    return undefined;
  }
  if (access === "was-open") {
    host.mkdirp(held, 0o700);
    warn(`lith: other users could write ${held}: it is set aside as ${aside}, and the cache starts empty\n`);
  }
  return dir;
}

/** Opens according to the environment: LITH_VERIFY=cache turns on verification. The host is written as one Pick: an intersection of object types is outside the subset model. */
export function openTier0(host: Pick<DriverHost, CacheFsMember | "env">, cacheDir: string, warn?: (text: string) => void): Tier0Store {
  return new Tier0Store(host, cacheDir, verifies(host.env, "cache"), Number(host.env("LITH_CACHE_MAX_GB")), warn);
}

export function zeroStats(): Record<Tier, TierStats> {
  return { tir: emptyStats(), hir: emptyStats(), hirDeps: emptyStats(), emit: emptyStats(), obj: emptyStats(), macro: emptyStats(), intl: emptyStats(), cmd: emptyStats(), bitcode: emptyStats() };
}
