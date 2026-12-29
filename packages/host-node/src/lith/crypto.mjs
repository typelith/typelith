// lith:crypto on Node, for the V8JS baselines (tools/trace.mjs): the same API as
// packages/std/src/lith/crypto.ts over node:crypto's createHash.
import { createHash as nodeCreateHash } from 'node:crypto';

const NAMES = {
  'SHA-1': 'sha1', 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512',
  sha1: 'sha1', sha256: 'sha256', sha384: 'sha384', sha512: 'sha512',
};

function nodeName(algorithm) {
  const name = Object.hasOwn(NAMES, algorithm) ? NAMES[algorithm] : undefined;
  if (name === undefined) throw new Error('Digest method not supported');
  return name;
}

const plain = (b) => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export class Hash {
  #hash;
  constructor(algorithm) {
    this.#hash = nodeCreateHash(nodeName(algorithm));
  }
  update(data) {
    try {
      this.#hash.update(data);
    } catch (e) {
      throw new Error(e.message);
    }
    return this;
  }
  digest() {
    try {
      return plain(this.#hash.digest());
    } catch (e) {
      throw new Error(e.message);
    }
  }
  digestHex() {
    return toHex(this.digest());
  }
}

export const createHash = (algorithm) => new Hash(algorithm);
export const digest = (algorithm, data) => new Hash(algorithm).update(data).digest();
export const digestHex = (algorithm, data) => toHex(digest(algorithm, data));
export const toHex = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
