// The two digests of the compiler:
// - SHA-256 (FIPS 180-4), synchronous: keys of the persistent caches and of content addressing (CAS, L1 / L2 keys, file hashes). The
//   host seam #digest computes it (natively lith:crypto, on Node node:crypto), so both hosts agree byte for byte.
// - `canonHash64Hex`: a 64-bit, non-cryptographic digest for names inside the compiler (symbol mangling, sigHash keys of overload
//   entries, suffixes of generated serde functions, fingerprints of MIR bodies in watch). The algorithm is CanonHash64
//   (int-tuples.ts CanonHasher: 32-bit multiplications and shifts only, the same on every host). It does not resist collisions:
//   a caller that uses it as a name reports a collision as an ICE (m5-mangle.ts, t2-serde.ts, reachability.ts), or only compares two
//   versions of one definition with it (mir/analysis/body-hash.ts).

import { sha256Hex } from "#digest";
import { asSha256Hex, type Sha256Hex } from "../ids.ts";
import { CanonHasher, type CanonHash64 } from "../types/int-tuples.ts";
import { encodeWtf8 } from "../wire/wtf8.ts";

/**
 * Incremental SHA-256: update only collects bytes in a growing buffer, digestHex hands them to the host once (#digest: ring natively,
 * node:crypto on Node). Compression in TS would be a hot spot of the self-hosted compiler (every TIR segment, every symbol name).
 */
export class Sha256 {
  private buf = new Uint8Array(64);
  private len = 0;
  /** The 4 bytes of updateU32LE (updateBytes copies them, so they can be reused). */
  private readonly word = new Uint8Array(4);

  updateBytes(data: Uint8Array): this {
    const need = this.len + data.byteLength;
    if (need > this.buf.byteLength) {
      const grown = new Uint8Array(Math.max(need, this.buf.byteLength * 2));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    this.buf.set(data, this.len);
    this.len = need;
    return this;
  }

  /** Strings are hashed as WTF-8: UTF-8 for well-formed ones, and lone surrogates do not collide with U+FFFD (wtf8.ts). */
  updateUtf8(str: string): this {
    return this.updateBytes(encodeWtf8(str));
  }

  updateU32LE(val: number): this {
    const b = this.word;
    b[0] = val & 0xff;
    b[1] = (val >>> 8) & 0xff;
    b[2] = (val >>> 16) & 0xff;
    b[3] = (val >>> 24) & 0xff;
    return this.updateBytes(b);
  }

  /** u32 LE byte length, then the WTF-8 bytes (UTF-8 for a well-formed string; lone surrogates stay apart): a sequence of fields hashes without ambiguity (cache keys). */
  updateFramedUtf8(str: string): this {
    const b = encodeWtf8(str);
    return this.updateU32LE(b.byteLength >>> 0).updateBytes(b);
  }

  digestHex(): Sha256Hex {
    return asSha256Hex(sha256Hex(this.buf.subarray(0, this.len)));
  }
}

export function sha256Bytes(data: Uint8Array): Sha256Hex {
  return asSha256Hex(sha256Hex(data));
}

export function sha256Utf8(text: string): Sha256Hex {
  return asSha256Hex(sha256Hex(encodeWtf8(text)));
}

/** CanonHash64 of a string's UTF-16 code units (CanonHasher.text), as 16 hexadecimal digits. The same on every host. */
export function canonHash64Hex(text: string): string {
  const h = new CanonHasher();
  h.text(text);
  return canonHash64ToHex(h.finish(0));
}

/** A CanonHash64 as 16 lower-case hexadecimal digits, `hi` first. */
export function canonHash64ToHex(h: CanonHash64): string {
  return h.hi.toString(16).padStart(8, "0") + h.lo.toString(16).padStart(8, "0");
}

/**
 * Names keys by their CanonHash64 and checks for collisions: the first key of a digest is remembered, and a later one must be the
 * same, otherwise it is an internal compiler error. Symbol mangling (m5-mangle.ts, one table per emission), sigHash keys
 * (reachability.ts, one per walk) and generated serde functions (t2-serde.ts, one per module) get their names here: a silent collision
 * would give two definitions one symbol or one specialization.
 */
export class CheckedNameHashes {
  private readonly minted = new Map<string, string>(); // detour-ok: digest -> first key, the collision check itself
  private readonly what: string;
  private readonly digest: (key: string) => string;

  constructor(what: string, digest: (key: string) => string = canonHash64Hex) {
    this.what = what;
    this.digest = digest;
  }

  hash(key: string): string {
    const h = this.digest(key);
    const prev = this.minted.get(h);
    if (prev === undefined) this.minted.set(h, key);
    else if (prev !== key) throw new Error(`[ICE] ${this.what} collision: ${h} is the digest of both "${prev}" and "${key}"`);
    return h;
  }
}
