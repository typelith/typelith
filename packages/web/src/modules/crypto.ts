import { integer, uniform, uuidv7 } from "@typelith/std/src/numbers/random.ts";
import { toHex } from "@typelith/std/src/text/hex.ts";
import { Sha256, supports } from "../sha256.ts";

export { toHex };

interface DigestState {
  update(data: Uint8Array): void;
  finish(): Uint8Array;
}

export class Hash {
  #state: DigestState | undefined;
  constructor(algorithm: { start(): DigestState }) {
    this.#state = algorithm.start();
  }
  #active(syscall: string): DigestState {
    if (this.#state) return this.#state;
    throw Object.assign(new Error("Digest already called"), { code: "ERR_CRYPTO_HASH_FINALIZED", syscall });
  }
  update(data: string | Uint8Array): Hash {
    const state = this.#active("update");
    if (typeof data !== "string") state.update(data);
    else {
      // Bound the UTF-8 temporary, keeping surrogate pairs together inside each update.
      const encoder = new TextEncoder();
      for (let i = 0; i < data.length;) {
        let end = Math.min(i + 4096, data.length);
        if (end < data.length && (data.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
        state.update(encoder.encode(data.slice(i, end)));
        i = end;
      }
    }
    return this;
  }
  digest(): Uint8Array;
  digest(encoding: "hex"): string;
  digest(encoding?: "hex"): Uint8Array | string {
    const bytes = this.#active("digest").finish();
    this.#state = undefined;
    return encoding === "hex" ? toHex(bytes) : bytes;
  }
}

export function createHash(algorithm: string): Hash {
  if (!supports(algorithm)) throw new Error("Digest method not supported");
  return new Hash({ start: () => new Sha256() });
}

export function hash(algorithm: string, data: string | Uint8Array): Uint8Array {
  return createHash(algorithm).update(data).digest();
}

export function randomBytes(size: number): Uint8Array {
  const data = new Uint8Array(integer(size, 0, 2147483647));
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
  return data;
}

export function randomInt(min: number, max?: number): number {
  return uniform(randomBytes, min, max);
}

export function randomUUIDv7(): string {
  return uuidv7(randomBytes(16));
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length");
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
